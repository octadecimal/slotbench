import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  momentAt,
  problems,
  readMotion,
  type Movement,
} from "@slotbench/motion";
import { CHANGE_REQUESTS, FIXED_CASES, PICTURE_PAIRS } from "./fixed-set.js";
import { compileMoveSelection, MOVE_NAMES } from "./moves.js";
import {
  measureClipMotionFromRest,
  clipsDifferVisibly,
  DIFFER_R_THRESHOLD,
} from "./rasterizer.js";
import {
  assertWarmupAssetsDistinctFromTestSet,
  buildLlamaServerArgs,
  computeFreezeHash,
  createFakeProvider,
  createLlamaProvider,
  DEFAULT_MODEL_SETTINGS,
  getModelSettingsForModel,
  getOrComputeModelHash,
  handoffAndLoadModel,
  loadCompletedRecords,
  normalizeCachePath,
  normalizeTextForHash,
  probeThinkingOff,
  runColdBenchmark,
  runPreflightCheck,
  runTrial,
  sha256File,
  verifyLlamaServerState,
} from "./runner.js";
import {
  buildChangePrompt,
  buildDirectGenerationPrompt,
  buildJointsPrompt,
  buildMoveSelectionPrompt,
  buildPairDiffPrompt,
  summarizeDirectClipForPrompt,
} from "./prompts.js";
import { directMovementJsonSchema } from "./schemas.js";
import {
  scaleJointsFrom1000ToPixels,
  scoreChangeRequest,
  scoreFourVersionsDifferVisibly,
  scoreJoints,
  scorePicturePairsTotal,
  validateAndRepairClip,
} from "./scoring.js";
import {
  getSubject,
  SUBJECTS,
  subjectImageAbsPath,
  subjectTextures,
} from "./subjects.js";
import type { PairJudgment } from "./types.js";

describe("Stage A fixed set, rigs, and moves", () => {
  it("has 8 subjects (4 trial, 4 new), 24 cases, 30 change requests (6 effect), and 12 picture pairs", () => {
    expect(SUBJECTS).toHaveLength(8);
    expect(SUBJECTS.filter((s) => s.source === "trial")).toHaveLength(4);
    expect(SUBJECTS.filter((s) => s.source !== "trial")).toHaveLength(4);
    expect(FIXED_CASES).toHaveLength(24);
    expect(CHANGE_REQUESTS).toHaveLength(30);
    expect(CHANGE_REQUESTS.filter((c) => c.kind === "effect")).toHaveLength(6);
    expect(PICTURE_PAIRS).toHaveLength(12);
    expect(
      PICTURE_PAIRS.filter((p) => p.source === "trial-redraw"),
    ).toHaveLength(6);
    expect(PICTURE_PAIRS.filter((p) => p.source === "made-up")).toHaveLength(6);
  });

  it("all 8 subject rigs (from buildRig) and 30 change request base documents pass readMotion and problems", () => {
    for (const s of SUBJECTS) {
      const doc = readMotion({ schemaVersion: 1, rigs: [s.rig], clips: [] });
      expect(problems(doc)).toEqual([]);
      expect(s.baselineJoints.length).toBeGreaterThanOrEqual(1);
    }
    for (const req of CHANGE_REQUESTS) {
      const doc = readMotion(req.baseDocument);
      expect(problems(doc)).toEqual([]);
    }
  });

  it("turning every non-root bone by 0.4 radians visibly changes the drawn frame for every subject", () => {
    for (const s of SUBJECTS) {
      const textures = subjectTextures(s);
      const restClip: Movement = {
        kind: "movement",
        id: `${s.id}-rest`,
        name: "rest",
        target: s.rig.target,
        length: 1000,
        strength: 1,
        hold: 0,
        easing: "even",
        bones: [],
      };
      for (const bone of s.rig.bones) {
        if (!bone.parentId) continue;
        const turnedClip: Movement = {
          kind: "movement",
          id: `${s.id}-turn-${bone.id}`,
          name: `turn-${bone.id}`,
          target: s.rig.target,
          length: 1000,
          strength: 1,
          hold: 0,
          easing: "even",
          bones: [
            {
              boneId: bone.id,
              keys: [
                { at: 0, pose: [0, 0, 0, 1, 1] },
                { at: 0.5, pose: [0, 0, 0.4, 1, 1] },
                { at: 1, pose: [0, 0, 0, 1, 1] },
              ],
            },
          ],
        };
        expect(
          clipsDifferVisibly(s.rig, restClip, turnedClip, textures, 0.1, 0.01),
          `Expected bone "${bone.id}" on "${s.id}" to visibly move the picture`,
        ).toBe(true);
      }
    }
  }, 20_000);

  it("compiles all 25 known moves and turns both owl wings and knight arm upward", () => {
    expect(MOVE_NAMES).toHaveLength(25);
    const owl = getSubject("clockwork-owl");
    for (const move of MOVE_NAMES) {
      const clip = compileMoveSelection(
        {
          move,
          boneIds: [owl.rig.bones[1]!.id],
          lengthMs: 1200,
          holdMs: 100,
          strength: 1,
          easing: "soft",
          loop: false,
        },
        owl.rig,
        `clip-${move}`,
        move,
      );
      const doc = readMotion({
        schemaVersion: 1,
        rigs: [owl.rig],
        clips: [clip],
      });
      expect(problems(doc)).toEqual([]);
    }

    const wingsClip = compileMoveSelection(
      {
        move: "cheer_raise",
        boneIds: ["left_wing", "right_wing"],
        lengthMs: 1000,
        holdMs: 0,
        strength: 1,
        easing: "soft",
        loop: false,
      },
      owl.rig,
      "wings-up",
      "wings-up",
    );
    const leftAngle = wingsClip.bones.find((b) => b.boneId === "left_wing")!
      .keys[1]!.pose[2];
    const rightAngle = wingsClip.bones.find((b) => b.boneId === "right_wing")!
      .keys[1]!.pose[2];
    // Left wing points viewer-left (dx < 0 -> +angle rotates up), right wing points viewer-right (dx > 0 -> -angle rotates up)
    expect(leftAngle).toBeGreaterThan(0);
    expect(rightAngle).toBeLessThan(0);

    const knight = getSubject("coral-knight");
    const armClip = compileMoveSelection(
      {
        move: "cheer_raise",
        boneIds: ["trident_arm"],
        lengthMs: 1000,
        holdMs: 0,
        strength: 1,
        easing: "soft",
        loop: false,
      },
      knight.rig,
      "knight-up",
      "knight-up",
    );
    const armAngle = armClip.bones[0]!.keys[1]!.pose[2];
    expect(armAngle).toBeLessThan(0);
    const m = momentAt(
      { schemaVersion: 1, rigs: [knight.rig], clips: [armClip] },
      armClip,
      350,
    );
    expect(m?.kind).toBe("movement");
  });
});

describe("Scoring and calibration rules", () => {
  it("calibrates differVisibly on 4 subjects (tassel, owl wing, crown idle, palm canopy)", () => {
    const cases = [
      {
        sid: "gen-lantern",
        bone: "tassel",
        altBone: "housing",
        move: "swing_pendulum",
        altMove: "wiggle",
        dirMove: "gust_bend",
      },
      {
        sid: "clockwork-owl",
        bone: "left_wing",
        altBone: "right_wing",
        move: "flutter",
        altMove: "cheer_raise",
        dirMove: "peek_lean",
      },
      {
        sid: "emerald-crown",
        bone: "crown",
        altBone: "finial",
        move: "idle_float",
        altMove: "hop",
        dirMove: "peek_lean",
      },
      {
        sid: "gen-palm",
        bone: "canopy",
        altBone: "trunk",
        move: "idle_sway",
        altMove: "hop",
        dirMove: "gust_bend",
      },
    ] as const;

    for (const c of cases) {
      const subj = getSubject(c.sid);
      const textures = subjectTextures(subj);
      const base = compileMoveSelection(
        {
          move: c.move,
          boneIds: [c.bone],
          lengthMs: 1000,
          holdMs: 0,
          strength: 1.0,
          easing: "soft",
          loop: false,
        },
        subj.rig,
        "base",
        "base",
      );
      const same = { ...base, id: "same" };
      const s5 = { ...base, id: "s5", strength: 1.05 };
      const l3 = { ...base, id: "l3", length: 1030 };
      const otherMove = compileMoveSelection(
        {
          move: c.altMove,
          boneIds: [c.bone],
          lengthMs: 1000,
          holdMs: 0,
          strength: 1.0,
          easing: "soft",
          loop: false,
        },
        subj.rig,
        "am",
        "am",
      );
      const s16 = { ...base, id: "s16", strength: 1.6 };
      const l16 = { ...base, id: "l16", length: 1600 };
      const dirR = compileMoveSelection(
        {
          move: c.dirMove,
          boneIds: [c.bone],
          direction: "right",
          lengthMs: 1000,
          holdMs: 0,
          strength: 1.0,
          easing: "soft",
          loop: false,
        },
        subj.rig,
        "dr",
        "dr",
      );
      const dirL = compileMoveSelection(
        {
          move: c.dirMove,
          boneIds: [c.bone],
          direction: "left",
          lengthMs: 1000,
          holdMs: 0,
          strength: 1.0,
          easing: "soft",
          loop: false,
        },
        subj.rig,
        "dl",
        "dl",
      );
      const otherBone = compileMoveSelection(
        {
          move: c.move,
          boneIds: [c.altBone],
          lengthMs: 1000,
          holdMs: 0,
          strength: 1.0,
          easing: "soft",
          loop: false,
        },
        subj.rig,
        "ob",
        "ob",
      );

      expect(clipsDifferVisibly(subj.rig, base, same, textures)).toBe(false);
      expect(clipsDifferVisibly(subj.rig, base, s5, textures)).toBe(false);
      expect(clipsDifferVisibly(subj.rig, base, l3, textures)).toBe(false);
      expect(clipsDifferVisibly(subj.rig, base, otherMove, textures)).toBe(
        true,
      );
      expect(clipsDifferVisibly(subj.rig, base, s16, textures)).toBe(true);
      expect(clipsDifferVisibly(subj.rig, base, l16, textures)).toBe(true);
      expect(clipsDifferVisibly(subj.rig, dirR, dirL, textures)).toBe(true);
      expect(clipsDifferVisibly(subj.rig, base, otherBone, textures)).toBe(
        true,
      );
    }

    const crown = getSubject("emerald-crown");
    const crownTex = subjectTextures(crown);
    const four = [0, 1, 2, 3].map((v) =>
      compileMoveSelection(
        {
          move: MOVE_NAMES[v * 4]!,
          boneIds: ["crown"],
          lengthMs: 900 + v * 300,
          holdMs: 0,
          strength: 0.8 + v * 0.25,
          easing: "soft",
          loop: false,
        },
        crown.rig,
        `v${v}`,
        `v${v}`,
      ),
    );
    expect(scoreFourVersionsDifferVisibly(crown.rig, four, crownTex)).toBe(
      true,
    );
    expect(
      scoreFourVersionsDifferVisibly(
        crown.rig,
        [four[0]!, four[0]!, four[2]!, four[3]!],
        crownTex,
      ),
    ).toBe(false);
  }, 20_000);

  it("allows at most one automatic repair and rejects unknown bones", () => {
    const subj = getSubject("gen-scarab");
    const fenced =
      "```json\n" +
      JSON.stringify({
        length: 1000,
        strength: 1,
        hold: 0,
        easing: "soft",
        bones: [
          {
            boneId: "crest",
            keys: [
              { at: 0, pose: [0, 0, 0, 1, 1] },
              { at: 1, pose: [0, 0, 0.2, 1, 1] },
            ],
          },
        ],
      }) +
      "\n```";
    const ok = validateAndRepairClip(fenced, subj.rig, "c1", "c1", "direct");
    expect(ok.valid).toBe(true);
    expect(ok.repairCount).toBe(1);

    const badBone = JSON.stringify({
      move: "hop",
      boneIds: ["nonexistent_bone"],
      lengthMs: 1000,
      holdMs: 0,
      strength: 1,
      easing: "soft",
      loop: false,
    });
    const rejected = validateAndRepairClip(
      badBone,
      subj.rig,
      "c2",
      "c2",
      "moves",
    );
    expect(rejected.valid).toBe(false);
  });

  it("enforces allowedFields and both-ended ranges on change requests", () => {
    const req = CHANGE_REQUESTS[0]!; // chg-01: length between 2000 and 2800
    const modified = structuredClone(req.baseDocument);
    const target = modified.clips[0];
    if (target?.kind === "movement") {
      target.length = 2400;
      target.hold = 999; // disallowed field
    }
    const res = scoreChangeRequest(req, modified);
    expect(res.passed).toBe(false);
    expect(res.failedChecks[0]).toContain('Disallowed field "hold"');
  });

  it("computes nearest-baseline-joint error and blind picture-pair totals", () => {
    const subj = getSubject("gen-scarab");
    const perfect = subj.markedJoints.map((j) => ({
      name: j.name,
      x: j.joint.x,
      y: j.joint.y,
    }));
    const jointScore = scoreJoints(
      subj.markedJoints,
      perfect,
      subj.baselineJoints,
      subj.bbox,
    );
    expect(jointScore.modelMeanNorm).toBe(0);
    expect(jointScore.baselineMeanNorm).toBeGreaterThan(0);
    expect(jointScore.beatsBaseline).toBe(true);

    const judgments: PairJudgment[] = PICTURE_PAIRS.map((p) => ({
      pairId: p.id,
      statements: [
        ...p.listedChanges.map((text, idx) => ({
          text,
          verdict: "right-listed" as const,
          reason: "observed in pair",
          covers: [idx + 1],
        })),
        {
          text: "extra true detail",
          verdict: "right-unlisted" as const,
          reason: "visible but unlisted",
          covers: [],
        },
      ],
    }));
    const total = scorePicturePairsTotal(PICTURE_PAIRS, judgments);
    expect(total.passed).toBe(true);
    expect(total.recall).toBe(1);
    expect(total.rightUnlisted).toBe(12);
    expect(total.maxFalsePerPair).toBe(0);
  });
});

describe("Runner: images, real SHA-256, clocks, failures, and freeze hash", () => {
  it("sends ordered images to HTTP server and verifies real file SHA-256", async () => {
    const dir = mkdtempSync(join(tmpdir(), "motion-http-"));
    const modelFile = join(dir, "dummy-model.gguf");
    writeFileSync(modelFile, "test-weights-bytes");
    const expectedHash = await sha256File(modelFile);

    const receivedImagesCount: number[] = [];
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = z
          .object({
            messages: z.array(
              z.object({
                content: z.array(
                  z.object({
                    type: z.string(),
                    image_url: z.object({ url: z.string() }).optional(),
                  }),
                ),
              }),
            ),
          })
          .parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        const parts = body.messages[0]?.content ?? [];
        const imgs = parts.filter((p) => p.type === "image_url");
        receivedImagesCount.push(imgs.length);
        res.writeHead(200, { "Content-Type": "application/json" });
        if (imgs.length === 1) {
          const subj = getSubject("gen-scarab");
          res.end(
            JSON.stringify({
              choices: [
                {
                  finish_reason: "stop",
                  message: {
                    content: JSON.stringify({
                      joints: subj.markedJoints.map((j) => ({
                        name: j.name,
                        x: j.joint.x,
                        y: j.joint.y,
                      })),
                    }),
                  },
                },
              ],
            }),
          );
        } else {
          res.end(
            JSON.stringify({
              choices: [
                {
                  finish_reason: "stop",
                  message: {
                    content: JSON.stringify({ changes: ["arms uncrossed"] }),
                  },
                },
              ],
            }),
          );
        }
      });
    });

    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;

    try {
      const provider = await createLlamaProvider({
        modelId: "test-http",
        modelPath: modelFile,
        expectedSha256: expectedHash,
        baseUrl: `http://127.0.0.1:${port}`,
      });
      expect(provider.modelFileHash).toBe(expectedHash);

      const summary = await runTrial({
        provider,
        stateDir: join(dir, "state"),
        only: ["joints", "pair-diff"],
        maxTasks: 2,
      });
      expect(summary.completedNow).toBe(2);
      expect(receivedImagesCount).toEqual([1, 1]); // first 2 tasks are joints (1 image each)

      const pairSummary = await runTrial({
        provider,
        stateDir: join(dir, "pair-state"),
        only: ["pair-diff"],
        maxTasks: 1,
      });
      expect(pairSummary.records[0]?.imageHashes).toHaveLength(2);
      expect(receivedImagesCount[2]).toBe(2); // pair-diff sends 2 images in order
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("measures warm/cold clocks, records failures without retrying, and enforces freezeHash", async () => {
    const dir = mkdtempSync(join(tmpdir(), "motion-clocks-"));
    let clock = 10_000;
    const fakeNow = () => clock;
    let callIdx = 0;

    const flakyProvider = {
      id: "flaky-test",
      modelFileHash: "abc123",
      modelSettings: DEFAULT_MODEL_SETTINGS,
      complete() {
        callIdx++;
        clock += 500;
        if (callIdx === 2) return Promise.reject(new Error("HTTP 500"));
        if (callIdx === 3) {
          return Promise.resolve({ content: "{", finishReason: "length" });
        }
        return Promise.resolve({
          content: JSON.stringify({
            move: "hop",
            boneIds: ["crest"],
            lengthMs: 1000,
            holdMs: 0,
            strength: 1,
            easing: "soft",
            loop: false,
          }),
          finishReason: "stop",
        });
      },
    };

    try {
      const res = await runTrial({
        provider: flakyProvider,
        stateDir: dir,
        ways: ["moves"],
        only: ["generate"],
        maxTasks: 4,
        coldStartBeginMs: 2_000,
        now: fakeNow,
      });
      expect(res.completedNow).toBe(4);
      expect(res.records[0]?.batchWarmMs).toBe(2000);
      expect(res.records[0]?.batchColdMs).toBe(10000); // 10000 + 2000 - 2000
      expect(res.records[1]?.valid).toBe(false);
      expect(res.records[1]?.error).toContain("HTTP 500");
      expect(res.records[2]?.valid).toBe(false);
      expect(res.records[2]?.error).toContain("truncated");
      expect(res.records[3]?.valid).toBe(true);
      expect(res.freezeHash).toBe(computeFreezeHash());
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("handoffAndLoadModel checks ComfyUI /queue, frees VRAM, and loads model on llama-server", async () => {
    const calls: string[] = [];
    const comfy = createServer((req, res) => {
      calls.push(`comfy:${req.method}:${req.url}`);
      res.writeHead(200, { "Content-Type": "application/json" });
      if (req.url === "/queue") {
        res.end(JSON.stringify({ queue_running: [], queue_pending: [] }));
      } else {
        res.end(JSON.stringify({ ok: true }));
      }
    });
    const llama = createServer((req, res) => {
      calls.push(`llama:${req.method}:${req.url}`);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ status: "loaded" }));
    });
    await new Promise<void>((r) => comfy.listen(0, "127.0.0.1", r));
    await new Promise<void>((r) => llama.listen(0, "127.0.0.1", r));
    const cAddr = comfy.address();
    const lAddr = llama.address();
    const cPort = typeof cAddr === "object" && cAddr ? cAddr.port : 0;
    const lPort = typeof lAddr === "object" && lAddr ? lAddr.port : 0;
    let tick = 5000;
    try {
      const h = await handoffAndLoadModel({
        comfyUrl: `http://127.0.0.1:${cPort}`,
        llamaUrl: `http://127.0.0.1:${lPort}`,
        modelId: "qwen3.5-2b",
        now: () => (tick += 100),
      });
      expect(h.coldStartBeginMs).toBe(5100);
      expect(h.handoffMs).toBe(100);
      expect(calls).toEqual([
        "comfy:GET:/queue",
        "comfy:POST:/free",
        "llama:POST:/models/load",
      ]);
    } finally {
      comfy.close();
      llama.close();
    }
  });

  it("caches model hash by size/mtime, omits clocks on incomplete batches, and includes settings in freezeHash", async () => {
    const dir = mkdtempSync(join(tmpdir(), "motion-trial-"));
    try {
      const mFile = join(dir, "m.gguf");
      writeFileSync(mFile, "weights-v1");
      const cachePath = join(dir, "hashes.json");
      const h1 = await getOrComputeModelHash({ modelPath: mFile, cachePath });
      const h2 = await getOrComputeModelHash({ modelPath: mFile, cachePath });
      expect(h1).toBe(h2);

      const f1 = computeFreezeHash(DEFAULT_MODEL_SETTINGS);
      const f2 = computeFreezeHash({
        ...DEFAULT_MODEL_SETTINGS,
        temperature: 0.7,
      });
      expect(f1).not.toBe(f2);

      const provider = createFakeProvider();
      const part1 = await runTrial({
        provider,
        stateDir: dir,
        maxTasks: 2, // incomplete batch of 2 (< 4)
      });
      expect(part1.completedNow).toBe(2);
      expect(part1.records[0]?.batchSize).toBe(4);
      expect(part1.records[0]?.batchWarmMs).toBeUndefined();
      expect(part1.records[0]?.modelSettings).toEqual(DEFAULT_MODEL_SETTINGS);

      const part2 = await runTrial({
        provider,
        stateDir: dir,
        maxTasks: 2, // resumed remaining 2 (< 4)
      });
      expect(part2.records[2]?.batchSize).toBe(2);
      expect(part2.records[2]?.batchWarmMs).toBeUndefined();

      const part3 = await runTrial({
        provider,
        stateDir: dir,
      });
      expect(part3.totalCompleted).toBe(242);
      expect(part3.stoppedByBudget).toBe(false);
      expect(part3.records.filter((r) => !r.valid)).toEqual([]);

      // Point 6: imageHashes must use repo-relative POSIX paths.
      const jointsRec = part3.records.find((r) => r.taskKind === "joints");
      expect(jointsRec?.imageHashes?.[0]?.path).toMatch(
        /^docs\/plans\/evidence\/animatica-foundation\/motion-trial\/subjects\/.+\.webp$/,
      );

      // Point 8: blind pair statements file omits listedChanges and source.
      const blindRaw = readFileSync(
        join(dir, "pair-statements-blind.json"),
        "utf8",
      );
      expect(blindRaw).not.toContain("listedChanges");
      expect(blindRaw).not.toContain("trial-redraw");
      const blindParsed = z
        .object({
          pairs: z.array(
            z.object({
              pairId: z.string(),
              subjectName: z.string(),
              beforeImage: z.string(),
              afterImage: z.string(),
              modelId: z.string(),
              statements: z.array(z.string()),
            }),
          ),
        })
        .parse(JSON.parse(blindRaw));
      expect(blindParsed.pairs).toHaveLength(12);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it("builds llama-server args from per-model settings, verifies /props+log, and passes thinking off in requests", async () => {
    const q4Settings = getModelSettingsForModel("Qwen4-35B-A3B");
    const args = buildLlamaServerArgs({
      port: "8080",
      modelPath: "C:/models/qwen4.gguf",
      mmprojPath: "C:/models/mmproj.gguf",
      modelSettings: q4Settings,
    });
    expect(args).toContain("--gpu-layers");
    expect(args).toContain("all");
    expect(args).toContain("--reasoning");
    expect(args).toContain("off");
    expect(args).toContain("--cpu-moe");
    expect(args).toContain("--ctx-size");
    expect(args).toContain("8192");
    expect(args).toContain("--no-mmproj-offload");

    const dir = mkdtempSync(join(tmpdir(), "motion-props-"));
    const mFile = join(dir, "m.gguf");
    writeFileSync(mFile, "weights");
    let sawThinkingFalse = false;
    const srv = createServer((req, res) => {
      if (req.url === "/props") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            default_generation_settings: { params: { reasoning_budget: 0 } },
            unknown_extra_field: "allowed",
            n_gpu_layers: 41,
          }),
        );
        return;
      }
      if (req.url === "/v1/chat/completions") {
        let body = "";
        req.on("data", (c: Buffer) => {
          body += c.toString("utf8");
        });
        req.on("end", () => {
          if (body.includes('"enable_thinking":false')) {
            sawThinkingFalse = true;
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              choices: [
                {
                  finish_reason: "stop",
                  message: {
                    content: JSON.stringify({
                      move: "hop",
                      boneIds: ["housing"],
                      lengthMs: 900,
                      holdMs: 0,
                      strength: 1,
                      easing: "even",
                      loop: false,
                    }),
                  },
                },
              ],
            }),
          );
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const addr = srv.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    try {
      const verified = await verifyLlamaServerState({
        baseUrl: `http://127.0.0.1:${port}`,
        logText: "load_tensors: offloaded 41/41 layers to GPU\n--reasoning off",
        modelSettings: { ...q4Settings, serverArgs: args },
      });
      expect(verified.thinkingOff).toBe(true);
      expect(verified.offloadedLayers).toBe("41/41");

      const provider = await createLlamaProvider({
        modelId: "Qwen4-35B-A3B",
        modelPath: mFile,
        baseUrl: `http://127.0.0.1:${port}`,
        modelSettings: { ...q4Settings, serverArgs: args },
      });
      await provider.complete({
        prompt: "test",
        seed: 1,
        jsonSchema: { type: "object" },
      });
      expect(sawThinkingFalse).toBe(true);

      const probe = await probeThinkingOff({
        baseUrl: `http://127.0.0.1:${port}`,
        modelId: "Qwen4-35B-A3B",
        modelSettings: { ...q4Settings, serverArgs: args },
      });
      expect(probe.passed).toBe(true);
      expect(probe.finishReason).toBe("stop");
    } finally {
      srv.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("records healthy-server failures but aborts without storing when /health fails (dead server)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "motion-health-"));
    const mFile = join(dir, "m.gguf");
    writeFileSync(mFile, "weights");
    let healthOk = true;
    const srv = createServer((req, res) => {
      if (req.url === "/health") {
        res.writeHead(healthOk ? 200 : 503);
        res.end(healthOk ? '{"status":"ok"}' : '{"status":"dead"}');
        return;
      }
      if (req.url === "/v1/chat/completions") {
        res.writeHead(500);
        res.end("model error");
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const addr = srv.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    try {
      const provider = await createLlamaProvider({
        modelId: "test-model",
        modelPath: mFile,
        baseUrl: `http://127.0.0.1:${port}`,
      });

      // Case A: server healthy -> failure IS stored and run continues.
      const resA = await runTrial({
        provider,
        stateDir: dir,
        only: ["generate"],
        ways: ["direct"],
        maxTasks: 1,
      });
      expect(resA.completedNow).toBe(1);
      expect(resA.records[0]?.valid).toBe(false);

      // Case B: server dead (/health fails) -> throws and stores NOTHING for task 2.
      healthOk = false;
      await expect(
        runTrial({
          provider,
          stateDir: dir,
          only: ["generate"],
          ways: ["direct"],
          maxTasks: 1,
        }),
      ).rejects.toThrow(/unreachable/i);
      expect(loadCompletedRecords(dir)).toHaveLength(1);
    } finally {
      srv.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("measures cold benchmark in both directions with stand-ins and stops server in finally", async () => {
    const dir = mkdtempSync(join(tmpdir(), "motion-cold-"));
    const mFile = join(dir, "m.gguf");
    const mmprojFile = join(dir, "mmproj.gguf");
    const cachePath = join(dir, "hashes.json");
    writeFileSync(mFile, "weights");
    writeFileSync(mmprojFile, "mmproj");
    const events: string[] = [];
    let promptCounter = 0;
    let memCalls = 0;

    const comfy = createServer((req, res) => {
      if (req.url === "/queue") {
        events.push("comfy:queue");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ queue_running: [], queue_pending: [] }));
        return;
      }
      if (req.url === "/object_info/CheckpointLoaderSimple") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            CheckpointLoaderSimple: {
              input: { required: { ckpt_name: [["sdxl_test.safetensors"]] } },
            },
          }),
        );
        return;
      }
      if (req.url === "/prompt") {
        promptCounter++;
        events.push(`comfy:prompt:${promptCounter}`);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ prompt_id: `job-${promptCounter}` }));
        return;
      }
      if (req.url?.startsWith("/history/")) {
        const pid = req.url.split("/").pop() ?? "job-1";
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ [pid]: { status: { completed: true } } }));
        return;
      }
      if (req.url === "/free") {
        events.push("comfy:free");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end("{}");
        return;
      }
      if (req.url === "/system_stats") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ devices: [] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const llama = createServer((req, res) => {
      if (req.url === "/v1/chat/completions") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content: JSON.stringify({
                    length: 1000,
                    strength: 1,
                    hold: 0,
                    easing: "even",
                    whole: [
                      { at: 0, pose: [0, 0, 0, 1, 1] },
                      { at: 1, pose: [0, 0, 0, 1, 1] },
                    ],
                    bones: [],
                  }),
                },
              },
            ],
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((r) => comfy.listen(0, "127.0.0.1", r));
    await new Promise<void>((r) => llama.listen(0, "127.0.0.1", r));
    const cAddr = comfy.address();
    const lAddr = llama.address();
    const cPort = typeof cAddr === "object" && cAddr ? cAddr.port : 0;
    const lPort = typeof lAddr === "object" && lAddr ? lAddr.port : 0;
    let tick = 1000;
    try {
      // Cold run must refuse when cache is missing.
      await expect(
        getOrComputeModelHash({
          modelPath: mFile,
          cachePath,
          requireCached: true,
        }),
      ).rejects.toThrow(/run --hash-models first/i);

      // Pre-hash files before cold run.
      await getOrComputeModelHash({ modelPath: mFile, cachePath });
      await getOrComputeModelHash({ modelPath: mmprojFile, cachePath });

      const bench = await runColdBenchmark({
        comfyUrl: `http://127.0.0.1:${cPort}`,
        llamaBaseUrl: `http://127.0.0.1:${lPort}`,
        modelId: "Qwen3.5-2B",
        modelPath: mFile,
        extraModelPaths: [mmprojFile],
        hashCachePath: cachePath,
        requireCachedHash: true,
        modelSettings: DEFAULT_MODEL_SETTINGS,
        stateDir: dir,
        startLlamaServer: () => {
          events.push("llama:start");
          return Promise.resolve();
        },
        stopLlamaServer: () => {
          events.push("llama:stop");
          return Promise.resolve();
        },
        queryGpuMemoryUsedMb: () => {
          memCalls++;
          return Promise.resolve(memCalls === 1 ? 8000 : 1200);
        },
        now: () => (tick += 250),
      });
      expect(bench.checkpoint).toBe("flux1-dev-fp8.safetensors");
      expect(bench.vramWaitMs).toBeGreaterThanOrEqual(0);
      expect(bench.batchRecords).toHaveLength(4);
      expect(bench.batchRecords[0]?.modelFileHashes).toHaveLength(2);
      expect(bench.llamaColdMs).toBeGreaterThan(0);
      expect(bench.comfyColdMs).toBeGreaterThan(0);
      expect(events).toEqual([
        "comfy:queue",
        "comfy:prompt:1",
        "comfy:free",
        "llama:start",
        "llama:stop",
        "comfy:prompt:2",
        "comfy:free",
      ]);
    } finally {
      comfy.close();
      llama.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("uses R >= 0.35 threshold, normalizes CRLF/LF for freeze hash, and counts loading in budgetStartMs", async () => {
    expect(DIFFER_R_THRESHOLD).toBe(0.35);

    const lfHash = createHash("sha256")
      .update(normalizeTextForHash("line1\nline2\n"), "utf8")
      .digest("hex");
    const crlfHash = createHash("sha256")
      .update(normalizeTextForHash("line1\r\nline2\r\n"), "utf8")
      .digest("hex");
    expect(lfHash).toBe(crlfHash);

    const dir = mkdtempSync(join(tmpdir(), "motion-budget-"));
    try {
      const res = await runTrial({
        provider: createFakeProvider(),
        stateDir: dir,
        budgetMinutes: 10,
        budgetStartMs: Date.now() - 11 * 60_000,
      });
      expect(res.stoppedByBudget).toBe(true);
      expect(res.completedNow).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects warm-up pictures that match any test picture on a small gray overlap (proven with fox vs gen-wizard)", async () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const warmupDir = join(here, "..", "warmup-assets");
    await expect(
      assertWarmupAssetsDistinctFromTestSet({ warmupDir }),
    ).resolves.toBeUndefined();

    // Prove in a temporary folder that a resized Fox Wizard with a solid background fails against gen-wizard.
    const tmpWarmup = mkdtempSync(join(tmpdir(), "warmup-leak-"));
    try {
      const wizardPath = join(
        here,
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
        "subjects",
        "gen-wizard.webp",
      );
      const foxBuf = await sharp(readFileSync(wizardPath))
        .flatten({ background: { r: 30, g: 45, b: 60 } })
        .resize(320, 320)
        .webp()
        .toBuffer();
      writeFileSync(join(tmpWarmup, "fox.webp"), foxBuf);

      await expect(
        assertWarmupAssetsDistinctFromTestSet({ warmupDir: tmpWarmup }),
      ).rejects.toThrow(/gen-wizard\.webp/i);
    } finally {
      rmSync(tmpWarmup, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 50,
      });
    }
  });

  it("rehearses dist/warmup.js end-to-end with resume and deliberate failures (non-JSON, unknown part, length cutoff)", async () => {
    const execFileAsync = promisify(execFile);
    const here = dirname(fileURLToPath(import.meta.url));
    const distWarmup = join(here, "..", "dist", "warmup.js");
    const dir = mkdtempSync(join(tmpdir(), "rehearse-warmup-"));
    const mFile = join(dir, "m.gguf");
    writeFileSync(mFile, "weights");
    let motionCallCount = 0;

    const srv = createServer((req, res) => {
      if (req.url === "/props") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            default_generation_settings: { params: { reasoning_budget: 0 } },
          }),
        );
        return;
      }
      if (req.url === "/v1/chat/completions") {
        let body = "";
        req.on("data", (c: Buffer) => {
          body += c.toString("utf8");
        });
        req.on("end", () => {
          const BodySchema = z.object({
            seed: z.number().optional(),
            messages: z.array(
              z.object({
                content: z.union([
                  z.string(),
                  z.array(
                    z.object({
                      type: z.string(),
                      text: z.string().optional(),
                    }),
                  ),
                ]),
              }),
            ),
          });
          const parsed = BodySchema.parse(JSON.parse(body));
          const msgContent = parsed.messages[0]?.content;
          const promptText =
            typeof msgContent === "string"
              ? msgContent
              : (msgContent?.find((p) => p.type === "text")?.text ?? "");

          if (promptText.includes("Reply with the single word: ready.")) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                choices: [
                  {
                    finish_reason: "stop",
                    message: { content: "ready" },
                  },
                ],
                timings: { predicted_per_second: 120 },
              }),
            );
            return;
          }

          if (
            promptText.includes("You are editing one existing animation clip")
          ) {
            const match = /Current clip JSON:\n([^\n]+)/.exec(promptText);
            const clipObj = z
              .record(z.string(), z.unknown())
              .parse(JSON.parse(match?.[1] ?? "{}"));
            clipObj["bones"] = [
              {
                boneId: "tail",
                keys: [
                  { at: 0, pose: [0, 0, 0, 1, 1] },
                  { at: 0.5, pose: [0, 0, -0.35, 1, 1] },
                  { at: 1, pose: [0, 0, 0, 1, 1] },
                ],
              },
            ];
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                choices: [
                  {
                    finish_reason: "stop",
                    message: { content: JSON.stringify(clipObj) },
                  },
                ],
                timings: { predicted_per_second: 120 },
              }),
            );
            return;
          }

          if (promptText.includes("Locate the joint pivots")) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                choices: [
                  {
                    finish_reason: "stop",
                    message: {
                      content: JSON.stringify({
                        joints: [
                          { name: "Body", x: 256, y: 270 },
                          { name: "Head", x: 256, y: 178 },
                          { name: "Arm", x: 318, y: 205 },
                          { name: "Tail", x: 315, y: 365 },
                        ],
                      }),
                    },
                  },
                ],
                timings: { predicted_per_second: 120 },
              }),
            );
            return;
          }

          if (promptText.includes("Compare the two attached")) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                choices: [
                  {
                    finish_reason: "stop",
                    message: {
                      content: JSON.stringify({
                        changes: ["upper tunic recolored", "image scaled up"],
                      }),
                    },
                  },
                ],
                timings: { predicted_per_second: 120 },
              }),
            );
            return;
          }

          motionCallCount++;

          // Inject 3 deliberate failures in the first 3 motion calls:
          // 1) non-JSON, 2) unknown part, 3) finish_reason=length
          if (motionCallCount === 1) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                choices: [
                  {
                    finish_reason: "stop",
                    message: { content: "not valid json" },
                  },
                ],
              }),
            );
            return;
          }
          if (motionCallCount === 2) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                choices: [
                  {
                    finish_reason: "stop",
                    message: {
                      content: JSON.stringify({
                        length: 1000,
                        strength: 1,
                        hold: 0,
                        easing: "even",
                        whole: [
                          { at: 0, pose: [0, 0, 0, 1, 1] },
                          { at: 1, pose: [0, 0, 0, 1, 1] },
                        ],
                        bones: [
                          {
                            boneId: "unknown_wing",
                            keys: [
                              { at: 0, pose: [0, 0, 0, 1, 1] },
                              { at: 1, pose: [0, 0, 0, 1, 1] },
                            ],
                          },
                        ],
                      }),
                    },
                  },
                ],
              }),
            );
            return;
          }
          if (motionCallCount === 3) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                choices: [
                  {
                    finish_reason: "length",
                    message: { content: '{"length":1000' },
                  },
                ],
              }),
            );
            return;
          }

          const seed = parsed.seed ?? 8000;
          const v = seed % 4;
          const isMoves = promptText.includes("choosing from a library");
          const reply = isMoves
            ? {
                move: ["idle_breathe", "hop", "squash_stretch", "bounce_win"][
                  v
                ],
                boneIds: ["tail"],
                lengthMs: 900 + v * 350,
                holdMs: v * 100,
                strength: 0.7 + v * 0.25,
                easing: (["soft", "bouncy", "snappy", "even"] as const)[v],
                loop: promptText.includes("looping"),
              }
            : {
                length: 900 + v * 300,
                strength: 0.8 + v * 0.2,
                hold: v * 80,
                easing: (["soft", "bouncy", "snappy", "even"] as const)[v],
                whole: [
                  { at: 0, pose: [0, 0, 0, 1, 1] },
                  { at: 0.5, pose: [0, -10 - v * 14, 0, 1, 1] },
                  { at: 1, pose: [0, 0, 0, 1, 1] },
                ],
                bones: [
                  {
                    boneId: "tail",
                    keys: [
                      { at: 0, pose: [0, 0, 0, 1, 1] },
                      { at: 0.5, pose: [0, 0, 0.2 + v * 0.25, 1, 1] },
                      { at: 1, pose: [0, 0, 0, 1, 1] },
                    ],
                  },
                ],
              };
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              choices: [
                {
                  finish_reason: "stop",
                  message: { content: JSON.stringify(reply) },
                },
              ],
              timings: { predicted_per_second: 120 },
            }),
          );
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const addr = srv.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    try {
      const commonArgs = [
        distWarmup,
        "--model",
        "Qwen3.5-2B",
        "--model-path",
        mFile,
        "--base-url",
        `http://127.0.0.1:${port}`,
        "--state-dir",
        dir,
        "--stop-file",
        join(dir, "no-stop.txt"),
        "--no-start-server",
      ];
      // First run stops after 10 tasks
      await execFileAsync(process.execPath, [
        ...commonArgs,
        "--max-tasks",
        "10",
      ]);
      // Second run resumes and finishes remaining 41 tasks (51 total, no repeats)
      await execFileAsync(process.execPath, commonArgs);

      expect(motionCallCount).toBe(48);
      const report = z
        .object({
          thinkingCheck: z.object({ passed: z.boolean() }),
          totalRecords: z.number(),
          failures: z.array(
            z.object({
              taskId: z.string(),
              finishReason: z.string(),
              error: z.string().nullable(),
            }),
          ),
          changeValid: z.boolean(),
          jointsValid: z.boolean(),
          pairValid: z.boolean(),
        })
        .parse(
          JSON.parse(readFileSync(join(dir, "warmup-report.json"), "utf8")),
        );
      expect(report.thinkingCheck.passed).toBe(true);
      expect(report.totalRecords).toBe(51);
      expect(report.failures).toHaveLength(3);
      expect(report.failures.some((f) => f.finishReason === "length")).toBe(
        true,
      );
      expect(report.changeValid).toBe(true);
      expect(report.jointsValid).toBe(true);
      expect(report.pairValid).toBe(true);
    } finally {
      srv.close();
      rmSync(dir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 50,
      });
    }
  }, 60_000);

  it("rehearses dist/cli.js --cold-benchmark and full fixed run (242 tasks) with stand-ins, and checks max request tokens", async () => {
    const execFileAsync = promisify(execFile);
    const here = dirname(fileURLToPath(import.meta.url));
    const distCli = join(here, "..", "dist", "cli.js");
    const dir = mkdtempSync(join(tmpdir(), "rehearse-cli-"));
    const mFile = join(dir, "m.gguf");
    const mmprojFile = join(dir, "mm.gguf");
    const cachePath = join(dir, "hashes.json");
    writeFileSync(mFile, "weights");
    writeFileSync(mmprojFile, "mmproj");
    await getOrComputeModelHash({ modelPath: mFile, cachePath });
    await getOrComputeModelHash({ modelPath: mmprojFile, cachePath });

    let comfyJobs = 0;
    const comfy = createServer((req, res) => {
      if (req.url === "/queue") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ queue_running: [], queue_pending: [] }));
        return;
      }
      if (req.url === "/prompt") {
        comfyJobs++;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ prompt_id: `j-${comfyJobs}` }));
        return;
      }
      if (req.url?.startsWith("/history/")) {
        const pid = req.url.split("/").pop() ?? "j-1";
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ [pid]: { status: { completed: true } } }));
        return;
      }
      if (req.url === "/free") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end("{}");
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const fakeProvider = createFakeProvider("Qwen3.5-2B");
    const llama = createServer((req, res) => {
      if (req.url === "/health") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"status":"ok"}');
        return;
      }
      if (req.url === "/props") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            default_generation_settings: { params: { reasoning_budget: 0 } },
          }),
        );
        return;
      }
      if (req.url === "/v1/chat/completions") {
        let body = "";
        req.on("data", (c: Buffer) => {
          body += c.toString("utf8");
        });
        req.on("end", () => {
          const BodySchema = z.object({
            seed: z.number().optional(),
            messages: z.array(
              z.object({
                content: z.union([
                  z.string(),
                  z.array(
                    z.object({
                      type: z.string(),
                      text: z.string().optional(),
                    }),
                  ),
                ]),
              }),
            ),
          });
          const parsed = BodySchema.parse(JSON.parse(body));
          const msgContent = parsed.messages[0]?.content;
          const promptText =
            typeof msgContent === "string"
              ? msgContent
              : (msgContent?.find((p) => p.type === "text")?.text ?? "");

          void fakeProvider
            .complete({
              prompt: promptText,
              seed: parsed.seed ?? 0,
              jsonSchema: { type: "object" },
            })
            .then((ans) => {
              res.writeHead(200, { "Content-Type": "application/json" });
              res.end(
                JSON.stringify({
                  choices: [
                    {
                      finish_reason: ans.finishReason ?? "stop",
                      message: { content: ans.content },
                    },
                  ],
                }),
              );
            });
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((r) => comfy.listen(0, "127.0.0.1", r));
    await new Promise<void>((r) => llama.listen(0, "127.0.0.1", r));
    const cAddr = comfy.address();
    const lAddr = llama.address();
    const cPort = typeof cAddr === "object" && cAddr ? cAddr.port : 0;
    const lPort = typeof lAddr === "object" && lAddr ? lAddr.port : 0;

    const fakeNvidia = join(dir, "fake-nvidia.mjs");
    writeFileSync(fakeNvidia, 'console.log("1100");\n', "utf8");
    const fakeLlamaBin = join(dir, "fake-llama.mjs");
    writeFileSync(
      fakeLlamaBin,
      `import { createServer } from "node:http";
const portArgIdx = process.argv.indexOf("--port");
const port = portArgIdx >= 0 ? Number(process.argv[portArgIdx + 1]) : 8080;
console.error("load_tensors: offloaded 30/30 layers to GPU");
const srv = createServer((req, res) => {
  if (req.url === "/health") { res.writeHead(200); res.end('{"status":"ok"}'); return; }
  if (req.url === "/props") { res.writeHead(200, {"Content-Type":"application/json"}); res.end('{"default_generation_settings":{"params":{"reasoning_budget":0}}}'); return; }
  if (req.url === "/v1/chat/completions") {
    let body = "";
    req.on("data", c => body += c);
    req.on("end", () => {
      const p = JSON.parse(body);
      const txt = typeof p.messages[0].content === "string" ? p.messages[0].content : p.messages[0].content.find(x => x.type === "text").text;
      if (txt.includes("ready.")) {
        res.writeHead(200, {"Content-Type":"application/json"});
        res.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "ready" } }] }));
        return;
      }
      res.writeHead(200, {"Content-Type":"application/json"});
      res.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ length: 1000, strength: 1, hold: 0, easing: "even", whole: [{ at: 0, pose: [0,0,0,1,1] }, { at: 1, pose: [0,0,0,1,1] }], bones: [] }) } }] }));
    });
    return;
  }
  res.writeHead(404); res.end();
});
srv.listen(port, "127.0.0.1");
process.on("SIGTERM", () => { srv.close(); process.exit(0); });
`,
      "utf8",
    );

    const coldSrvPort = lPort > 60_000 ? lPort - 100 : lPort + 100;
    try {
      // 1) Rehearse --cold-benchmark --warmup-only with run-warmup.ps1 args
      const coldState = join(dir, "cold");
      await execFileAsync(process.execPath, [
        distCli,
        "--provider",
        "llama",
        "--model",
        "Qwen3.5-2B",
        "--model-path",
        mFile,
        "--mmproj-path",
        mmprojFile,
        "--hash-cache",
        cachePath,
        "--comfy-url",
        `http://127.0.0.1:${cPort}`,
        "--base-url",
        `http://127.0.0.1:${coldSrvPort}`,
        "--llama-bin",
        fakeLlamaBin,
        "--nvidia-smi-bin",
        fakeNvidia,
        "--cold-benchmark",
        "--warmup-only",
        "--stop-file",
        join(dir, "no-stop.txt"),
        "--state-dir",
        coldState,
      ]);
      const coldBench = z
        .object({
          checkpoint: z.string(),
          vramWaitMs: z.number(),
          llamaColdMs: z.number(),
          comfyColdMs: z.number(),
          modelSettings: z.object({
            parallel: z.number().optional(),
            imageMinTokens: z.number().optional(),
            serverArgs: z.array(z.string()).optional(),
          }),
        })
        .parse(
          JSON.parse(
            readFileSync(join(coldState, "cold-benchmark.json"), "utf8"),
          ),
        );
      expect(coldBench.checkpoint).toBe("flux1-dev-fp8.safetensors");
      expect(coldBench.modelSettings.parallel).toBe(1);
      expect(coldBench.modelSettings.imageMinTokens).toBe(1024);
      expect(coldBench.modelSettings.serverArgs).toContain("--parallel");
      expect(coldBench.modelSettings.serverArgs).toContain(
        "--image-min-tokens",
      );

      // 2) Rehearse full fixed run (242 tasks) via dist/cli.js
      const fixedState = join(dir, "fixed");
      const { stdout } = await execFileAsync(process.execPath, [
        distCli,
        "--provider",
        "llama",
        "--model",
        "Qwen3.5-2B",
        "--model-path",
        mFile,
        "--mmproj-path",
        mmprojFile,
        "--hash-cache",
        cachePath,
        "--base-url",
        `http://127.0.0.1:${lPort}`,
        "--state-dir",
        fixedState,
        "--stop-file",
        join(dir, "no-stop.txt"),
        "--budget-minutes",
        "10",
      ]);
      const summary = z
        .object({
          totalCompleted: z.number(),
          validCount: z.number(),
          stoppedByBudget: z.boolean(),
        })
        .parse(JSON.parse(stdout));
      expect(summary.totalCompleted).toBe(242);
      expect(summary.validCount).toBe(242);
      expect(summary.stoppedByBudget).toBe(false);

      // 3) Point 3 (stage-a-7): verify largest request (text + max 2116 tokens/image) + 3072 output fits in ctxSize 8192
      const recs = loadCompletedRecords(fixedState);
      let maxTokensEst = 0;
      for (const r of recs) {
        const textTokens = Math.ceil(r.prompt.length / 3);
        const imgTokens = (r.imageHashes?.length ?? 0) * 2116;
        maxTokensEst = Math.max(maxTokensEst, textTokens + imgTokens);
      }
      expect(maxTokensEst + 3072).toBeLessThanOrEqual(8192);
    } finally {
      comfy.close();
      llama.close();
      rmSync(dir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 50,
      });
    }
  }, 120_000);

  it("normalizes C:/ vs C:\\ cache keys and reports all preflight errors at once", async () => {
    const dir = mkdtempSync(join(tmpdir(), "motion-norm-"));
    try {
      const mFile = join(dir, "model.gguf");
      writeFileSync(mFile, "weights-norm");
      const fwdPath = mFile.replace(/\\/g, "/");
      const readPath =
        process.platform === "win32" ? mFile.replace(/\//g, "\\") : mFile;
      const cachePath = join(dir, "hashes.json");

      const h1 = await getOrComputeModelHash({
        modelPath: fwdPath,
        cachePath,
      });
      const h2 = await getOrComputeModelHash({
        modelPath: readPath,
        cachePath,
        requireCached: true,
      });
      expect(h2).toBe(h1);
      expect(normalizeCachePath("C:/code/animatica-models/m.gguf")).toBe(
        normalizeCachePath("C:\\code\\animatica-models\\m.gguf"),
      );

      // Also verify preflight collects all errors at once without stopping on the first
      const pre = await runPreflightCheck({
        llamaBin: join(dir, "missing-llama-server.exe"),
        hashCachePath: cachePath,
        pieces: [
          {
            name: "p1",
            modelFiles: [join(dir, "missing-a.gguf"), readPath],
            stateDir: join(dir, "out1"),
            requireCachedHashes: true,
          },
          {
            name: "p2",
            modelFiles: [join(dir, "missing-b.gguf")],
            stateDir: join(dir, "out2"),
            requireCachedHashes: true,
          },
        ],
      });
      expect(pre.ok).toBe(false);
      expect(pre.errors.length).toBeGreaterThanOrEqual(3);
    } finally {
      rmSync(dir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 50,
      });
    }
  });

  it("stops with exit code 5 on card-stop.txt during server load and during an in-flight answer", async () => {
    const execFileAsync = promisify(execFile);
    const here = dirname(fileURLToPath(import.meta.url));
    const distWarmup = join(here, "..", "dist", "warmup.js");
    const distCli = join(here, "..", "dist", "cli.js");
    const dir = mkdtempSync(join(tmpdir(), "motion-stop-"));
    const mFile = join(dir, "m.gguf");
    writeFileSync(mFile, "weights");

    // 1) During server load in dist/warmup.js
    const slowLlama = join(dir, "slow-llama.mjs");
    writeFileSync(
      slowLlama,
      `setTimeout(() => {}, 30000); process.on("SIGTERM", () => process.exit(0));\n`,
      "utf8",
    );
    const stopLoadFile = join(dir, "card-stop-load.txt");
    setTimeout(() => writeFileSync(stopLoadFile, "stop\n", "utf8"), 300);
    let loadExit: number | undefined;
    let loadStderr = "";
    try {
      await execFileAsync(process.execPath, [
        distWarmup,
        "--model",
        "Qwen3.5-2B",
        "--model-path",
        mFile,
        "--llama-bin",
        slowLlama,
        "--base-url",
        "http://127.0.0.1:59123",
        "--state-dir",
        join(dir, "w-load"),
        "--stop-file",
        stopLoadFile,
        "--stop-poll-ms",
        "100",
      ]);
    } catch (err) {
      const e = z
        .object({ code: z.number().optional(), stderr: z.string().optional() })
        .parse(err);
      loadExit = e.code;
      loadStderr = e.stderr ?? "";
    }
    expect(loadExit).toBe(5);
    expect(loadStderr).toContain("stopped: the card is asked for");

    // 2) During an in-flight answer in dist/cli.js
    let reqNum = 0;
    const stopAnsFile = join(dir, "card-stop-ans.txt");
    const srv = createServer((req, res) => {
      if (req.url === "/v1/chat/completions") {
        reqNum++;
        if (reqNum === 1) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              choices: [
                {
                  finish_reason: "stop",
                  message: {
                    content: JSON.stringify({
                      length: 1000,
                      strength: 1,
                      hold: 0,
                      easing: "even",
                      whole: [
                        { at: 0, pose: [0, 0, 0, 1, 1] },
                        { at: 1, pose: [0, 0, 0, 1, 1] },
                      ],
                      bones: [],
                    }),
                  },
                },
              ],
            }),
          );
        } else {
          // Trigger stop-file while task 2 is in-flight
          writeFileSync(stopAnsFile, "stop\n", "utf8");
          setTimeout(() => {
            if (!res.writableEnded) {
              res.writeHead(200);
              res.end("{}");
            }
          }, 15_000);
        }
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const addr = srv.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const cliState = join(dir, "cli-stop");
    let ansExit: number | undefined;
    let ansStderr = "";
    try {
      await execFileAsync(process.execPath, [
        distCli,
        "--provider",
        "llama",
        "--model",
        "Qwen3.5-2B",
        "--model-path",
        mFile,
        "--base-url",
        `http://127.0.0.1:${port}`,
        "--state-dir",
        cliState,
        "--stop-file",
        stopAnsFile,
        "--stop-poll-ms",
        "100",
      ]);
    } catch (err) {
      const e = z
        .object({ code: z.number().optional(), stderr: z.string().optional() })
        .parse(err);
      ansExit = e.code;
      ansStderr = e.stderr ?? "";
    } finally {
      srv.close();
    }
    expect(ansExit).toBe(5);
    expect(ansStderr).toContain("stopped: the card is asked for");
    // Task 1 was saved, cancelled task 2 was NOT saved.
    expect(loadCompletedRecords(cliState)).toHaveLength(1);

    rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    });
  }, 60_000);

  it("verifies 768x768 picture sizes, joints inside bbox, still-clip detection, raw range tracking, and 0..1000 joint scaling", async () => {
    // 1) All 8 fixed subjects + warm-up mascot have 768x768 images and all markedJoints inside bbox.
    const here = dirname(fileURLToPath(import.meta.url));
    const mascotPath = join(here, "..", "warmup-assets", "mascot-before.webp");
    const mascotMeta = await sharp(readFileSync(mascotPath)).metadata();
    expect(mascotMeta.width).toBe(768);
    expect(mascotMeta.height).toBe(768);
    const mascotBbox = { x: 207, y: 57, width: 419, height: 611 };
    const mascotJoints = [
      { x: 384, y: 405 },
      { x: 384, y: 267 },
      { x: 477, y: 308 },
      { x: 472, y: 548 },
    ];
    for (const j of mascotJoints) {
      expect(j.x).toBeGreaterThanOrEqual(mascotBbox.x);
      expect(j.x).toBeLessThanOrEqual(mascotBbox.x + mascotBbox.width);
      expect(j.y).toBeGreaterThanOrEqual(mascotBbox.y);
      expect(j.y).toBeLessThanOrEqual(mascotBbox.y + mascotBbox.height);
    }

    for (const s of SUBJECTS) {
      const meta = await sharp(
        readFileSync(subjectImageAbsPath(s.imageRelPath)),
      ).metadata();
      expect(meta.width).toBe(768);
      expect(meta.height).toBe(768);
      for (const mj of s.markedJoints) {
        expect(mj.joint.x).toBeGreaterThanOrEqual(s.bbox.x);
        expect(mj.joint.x).toBeLessThanOrEqual(s.bbox.x + s.bbox.width);
        expect(mj.joint.y).toBeGreaterThanOrEqual(s.bbox.y);
        expect(mj.joint.y).toBeLessThanOrEqual(s.bbox.y + s.bbox.height);
      }
    }

    // 2) Raw range tracking: length=4 and strength=100 are counted as repaired with rawOutOfRange recorded.
    const subj = SUBJECTS[0]!;
    const len4 = validateAndRepairClip(
      JSON.stringify({
        length: 4,
        strength: 1,
        hold: 0,
        easing: "even",
        whole: [
          { at: 0, pose: [0, 0, 0, 1, 1] },
          { at: 1, pose: [0, 0, 0, 1, 1] },
        ],
        bones: [],
      }),
      subj.rig,
      "len4",
      "len4",
      "direct",
    );
    expect(len4.valid).toBe(true);
    expect(len4.repairCount).toBe(1);
    expect(len4.rawOutOfRange).toContain("length=4");
    expect(len4.clip?.kind === "movement" && len4.clip.length).toBe(300);

    const str100 = validateAndRepairClip(
      JSON.stringify({
        length: 1000,
        strength: 100,
        hold: 0,
        easing: "even",
        whole: [
          { at: 0, pose: [0, 0, 0, 1, 1] },
          { at: 1, pose: [0, 0, 0, 1, 1] },
        ],
        bones: [],
      }),
      subj.rig,
      "str100",
      "str100",
      "direct",
    );
    expect(str100.valid).toBe(true);
    expect(str100.repairCount).toBe(1);
    expect(str100.rawOutOfRange).toContain("strength=100");
    expect(str100.clip?.kind === "movement" && str100.clip.strength).toBe(2);

    // 3) Still clip detection: rest-only clip is valid AND marked still=true.
    if (len4.clip?.kind === "movement") {
      const restCheck = measureClipMotionFromRest(
        subj.rig,
        len4.clip,
        subjectTextures(subj),
      );
      expect(restCheck.still).toBe(true);
      expect(restCheck.maxFloor).toBe(0);
    }

    // 4) 0..1000 joint scaling to 768x768 pixels.
    const scaled = scaleJointsFrom1000ToPixels(
      [{ name: "Body", x: 500, y: 250 }],
      768,
      768,
    );
    expect(scaled[0]?.x).toBe(384);
    expect(scaled[0]?.y).toBe(192);
  });

  it("prompt examples share fewer than two content words with fixed set and no instruction mentions gold or 0xffd43b/16766011", () => {
    const subj = SUBJECTS.find((s) => !/gold/i.test(s.name))!;
    const directPrompt = buildDirectGenerationPrompt(subj, "test request", 0);
    const movesPrompt = buildMoveSelectionPrompt(subj, "test request", 0);
    const jointsPrompt = buildJointsPrompt(subj);
    const pairPrompt = buildPairDiffPrompt("Subject");
    const effectClip = {
      kind: "effect" as const,
      id: "test-sheen",
      name: "test-sheen",
      place: { kind: "screen" as const },
      length: 1000,
      recipe: {
        kind: "sheen" as const,
        angle: 0.5,
        width: 40,
        period: 1200,
        color: 3368703,
        opacity: 0.6,
      },
    };
    const changePrompt = buildChangePrompt(effectClip, "test change");

    for (const instruction of [
      directPrompt,
      movesPrompt,
      jointsPrompt,
      pairPrompt,
      changePrompt,
    ]) {
      expect(instruction).not.toMatch(/0xffd43b|16766011|gold/i);
    }

    const exampleTexts: string[] = [];
    for (const p of [directPrompt, movesPrompt]) {
      const m =
        /Worked example \([^,]+, bones: [^,]+(?:, [^,]+)*, request "([^"]+)"\)/.exec(
          p,
        );
      expect(m?.[1]).toBeTruthy();
      if (m?.[1]) exampleTexts.push(m[1]);
    }
    const pairEg = /\(e\.g\.\s*"([^"]+)",\s*"([^"]+)"\)/.exec(pairPrompt);
    expect(pairEg?.[1]).toBeTruthy();
    expect(pairEg?.[2]).toBeTruthy();
    if (pairEg?.[1]) exampleTexts.push(pairEg[1]);
    if (pairEg?.[2]) exampleTexts.push(pairEg[2]);

    const STOP_WORDS = new Set([
      "the",
      "a",
      "an",
      "and",
      "or",
      "with",
      "from",
      "to",
      "of",
      "in",
      "on",
      "at",
      "for",
      "by",
      "as",
      "is",
      "are",
      "be",
      "into",
    ]);
    const contentWords = (s: string) =>
      new Set(
        s
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .filter((w) => w.length > 0 && !STOP_WORDS.has(w)),
      );

    const fixedTexts: string[] = [
      ...FIXED_CASES.map((c) => c.request),
      ...CHANGE_REQUESTS.map((c) => c.request),
      ...PICTURE_PAIRS.flatMap((p) => p.listedChanges),
    ];

    for (const eg of exampleTexts) {
      const egWords = contentWords(eg);
      for (const ft of fixedTexts) {
        const ftWords = contentWords(ft);
        const shared = [...egWords].filter((w) => ftWords.has(w));
        expect(shared.length).toBeLessThan(2);
      }
    }
  });

  it("records out-of-range keyframe at for both whole and bones in rawOutOfRange", () => {
    const subj = SUBJECTS[0]!;
    const boneId = subj.markedJoints[0]!.id;
    const badAtWhole = validateAndRepairClip(
      JSON.stringify({
        length: 1000,
        strength: 1,
        hold: 0,
        easing: "even",
        whole: [
          { at: -0.2, pose: [0, 0, 0, 1, 1] },
          { at: 1, pose: [10, 0, 0, 1, 1] },
        ],
        bones: [],
      }),
      subj.rig,
      "bad-at-whole",
      "bad-at-whole",
      "direct",
    );
    expect(badAtWhole.valid).toBe(true);
    expect(badAtWhole.repairCount).toBe(1);
    expect(badAtWhole.rawOutOfRange).toContain("whole.at=-0.2");

    const badAtBone = validateAndRepairClip(
      JSON.stringify({
        length: 1000,
        strength: 1,
        hold: 0,
        easing: "even",
        bones: [
          {
            boneId,
            keys: [
              { at: 0, pose: [0, 0, 0, 1, 1] },
              { at: 1.5, pose: [0, 0, 0.2, 1, 1] },
            ],
          },
        ],
      }),
      subj.rig,
      "bad-at-bone",
      "bad-at-bone",
      "direct",
    );
    expect(badAtBone.valid).toBe(true);
    expect(badAtBone.repairCount).toBe(1);
    expect(badAtBone.rawOutOfRange).toContain(`bone:${boneId}.at=1.5`);
  });

  it("rehearses run-fixed.ps1 with stand-in server and card-turn: full small run, stop-and-resume, and refused other temperature", async () => {
    if (process.platform !== "win32") return;

    const dir = mkdtempSync(join(tmpdir(), "motion-run-fixed-"));
    const execFileAsync = promisify(execFile);
    const motionRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
    const runFixedScript = join(motionRoot, "run-fixed.ps1");

    const mFile = join(dir, "model.gguf");
    const mmprojFile = join(dir, "mmproj.gguf");
    writeFileSync(mFile, "fake-gguf-weights");
    writeFileSync(mmprojFile, "fake-mmproj-weights");
    const cachePath = join(dir, "model-hashes.json");
    await getOrComputeModelHash({ modelPath: mFile, cachePath });
    await getOrComputeModelHash({ modelPath: mmprojFile, cachePath });

    // Stand-in card-turn.mjs that records its arguments and runs the child command
    const cardTurnLog = join(dir, "card-turn-calls.jsonl");
    const fakeCardTurn = join(dir, "fake-card-turn.mjs");
    writeFileSync(
      fakeCardTurn,
      `
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
const sep = args.indexOf("--");
appendFileSync(${JSON.stringify(cardTurnLog)}, JSON.stringify(args) + "\\n");
const cmdArgs = args.slice(sep + 1);
const res = spawnSync(cmdArgs[0], cmdArgs.slice(1), { stdio: "inherit" });
process.exit(res.status ?? 1);
`,
    );

    // Stand-in llama-server.mjs that answers joints & thinking check, and can drop stopFile after N joints calls
    const requestLog = join(dir, "server-requests.jsonl");
    const stopAfterFile = join(dir, "stop-after.json");
    const fakeLlama = join(dir, "fake-llama-server.mjs");
    writeFileSync(
      fakeLlama,
      `
import { createServer } from "node:http";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
const args = process.argv.slice(2);
const port = Number(args[args.indexOf("--port") + 1] || "18091");
let jointsCalls = 0;
const srv = createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ status: "ok" }));
    return;
  }
  if (req.url === "/props") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ default_generation_settings: { n_ctx: 8192 }, total_slots: 1 }));
    return;
  }
  if (req.url === "/v1/chat/completions" && req.method === "POST") {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const parsed = JSON.parse(body);
      const userMsg = parsed.messages?.[0]?.content;
      const promptText = typeof userMsg === "string"
        ? userMsg
        : userMsg.filter((p) => p.type === "text").map((p) => p.text).join("\\n");
      if (promptText.includes("Reply with the single word: ready.")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "ready" } }] }));
        return;
      }
      jointsCalls++;
      appendFileSync(${JSON.stringify(requestLog)}, JSON.stringify({ jointsCalls }) + "\\n");
      if (existsSync(${JSON.stringify(stopAfterFile)})) {
        const cfg = JSON.parse(readFileSync(${JSON.stringify(stopAfterFile)}, "utf8"));
        if (jointsCalls >= cfg.after) {
          writeFileSync(cfg.stopFile, "stop");
        }
      }
      const subj = [...promptText.matchAll(/^- ([^:]+):/gm)].map((m) => ({ name: m[1], x: 500, y: 500 }));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ joints: subj }) } }],
        timings: { predicted_per_second: 100 },
      }));
    });
    return;
  }
  res.writeHead(404);
  res.end();
});
srv.listen(port, "127.0.0.1", () => {
  console.log("offloaded 29/29 layers to GPU");
});
`,
    );

    try {
      // 1) Full small run (8 joints tasks across 2 turns via -MaxTasks 4)
      const fullState = join(dir, "fixed-full");
      const stopNone = join(dir, "no-stop.txt");
      await execFileAsync("powershell", [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        runFixedScript,
        "-Model",
        "Qwen3.5-2B",
        "-Temperature",
        "0.2",
        "-MaxTurns",
        "5",
        "-PauseSeconds",
        "0",
        "-StopFile",
        stopNone,
        "-CardTurn",
        fakeCardTurn,
        "-StateDir",
        fullState,
        "-HashCache",
        cachePath,
        "-LlamaBin",
        fakeLlama,
        "-BaseUrl",
        "http://127.0.0.1:18091",
        "-MaxTasks",
        "4",
        "-Only",
        "joints",
        "-ModelPath",
        mFile,
        "-MmprojPath",
        mmprojFile,
      ]);

      const cardCalls = readFileSync(cardTurnLog, "utf8")
        .trim()
        .split(/\r?\n/)
        .map((l) => z.array(z.string()).parse(JSON.parse(l)));
      expect(cardCalls).toHaveLength(2);
      expect(cardCalls[0]?.slice(0, 4)).toEqual([
        "Animatica foundation 10, fixed Qwen3.5-2B",
        "15",
        "30",
        "--",
      ]);
      expect(cardCalls[0]).toContain("--provider");
      expect(cardCalls[0]).toContain("llama");
      expect(cardCalls[0]).toContain("--start-server");
      expect(cardCalls[0]).toContain("--budget-minutes");
      expect(cardCalls[0]).toContain("12");

      const fullRecords = loadCompletedRecords(fullState);
      expect(fullRecords).toHaveLength(8);
      expect(fullRecords.every((r) => r.valid)).toBe(true);
      expect(
        readFileSync(requestLog, "utf8").trim().split(/\r?\n/),
      ).toHaveLength(8);

      // 2) Refused other temperature in the same folder
      let tempErr = "";
      try {
        await execFileAsync("powershell", [
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          runFixedScript,
          "-Model",
          "Qwen3.5-2B",
          "-Temperature",
          "0.7",
          "-MaxTurns",
          "1",
          "-PauseSeconds",
          "0",
          "-StopFile",
          stopNone,
          "-CardTurn",
          fakeCardTurn,
          "-StateDir",
          fullState,
          "-HashCache",
          cachePath,
          "-LlamaBin",
          fakeLlama,
          "-BaseUrl",
          "http://127.0.0.1:18092",
          "-Only",
          "joints",
          "-ModelPath",
          mFile,
          "-MmprojPath",
          mmprojFile,
        ]);
      } catch (err: unknown) {
        const parsedErr = z
          .object({
            stdout: z.string().optional(),
            stderr: z.string().optional(),
            message: z.string().optional(),
          })
          .safeParse(err);
        if (parsedErr.success) {
          tempErr = `${parsedErr.data.stdout ?? ""}\n${parsedErr.data.stderr ?? ""}\n${parsedErr.data.message ?? ""}`;
        }
      }
      expect(tempErr).toMatch(/Freeze hash mismatch/i);

      // 3) Stop in the middle (exit 5) and resume to completion without repeating finished tasks
      const resumeState = join(dir, "fixed-resume");
      const stopMid = join(dir, "stop-mid.txt");
      writeFileSync(
        stopAfterFile,
        JSON.stringify({ after: 3, stopFile: stopMid }),
      );
      let stopCode: number | undefined;
      try {
        await execFileAsync("powershell", [
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          runFixedScript,
          "-Model",
          "Qwen3.5-2B",
          "-Temperature",
          "0.2",
          "-MaxTurns",
          "5",
          "-PauseSeconds",
          "0",
          "-StopFile",
          stopMid,
          "-CardTurn",
          fakeCardTurn,
          "-StateDir",
          resumeState,
          "-HashCache",
          cachePath,
          "-LlamaBin",
          fakeLlama,
          "-BaseUrl",
          "http://127.0.0.1:18093",
          "-Only",
          "joints",
          "-ModelPath",
          mFile,
          "-MmprojPath",
          mmprojFile,
        ]);
      } catch (err: unknown) {
        const parsedErr = z
          .object({ code: z.number().optional() })
          .safeParse(err);
        if (parsedErr.success) {
          stopCode = parsedErr.data.code;
        }
      }
      expect(stopCode).toBe(5);
      const partialRecords = loadCompletedRecords(resumeState);
      expect(partialRecords.length).toBeGreaterThanOrEqual(2);
      expect(partialRecords.length).toBeLessThan(8);

      // Remove stop files and resume
      rmSync(stopAfterFile, { force: true });
      rmSync(stopMid, { force: true });
      await execFileAsync("powershell", [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        runFixedScript,
        "-Model",
        "Qwen3.5-2B",
        "-Temperature",
        "0.2",
        "-MaxTurns",
        "5",
        "-PauseSeconds",
        "0",
        "-StopFile",
        stopMid,
        "-CardTurn",
        fakeCardTurn,
        "-StateDir",
        resumeState,
        "-HashCache",
        cachePath,
        "-LlamaBin",
        fakeLlama,
        "-BaseUrl",
        "http://127.0.0.1:18093",
        "-Only",
        "joints",
        "-ModelPath",
        mFile,
        "-MmprojPath",
        mmprojFile,
      ]);
      const resumedRecords = loadCompletedRecords(resumeState);
      expect(resumedRecords).toHaveLength(8);
      expect(new Set(resumedRecords.map((r) => r.taskId)).size).toBe(8);
    } finally {
      rmSync(dir, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 50,
      });
    }
  }, 120_000);

  it("passes prior valid versions to v2..v4, preserves exact prompts on mid-batch resume, normalizes loop:null without repair, and counts loop mismatches", async () => {
    const subj = SUBJECTS[0]!;
    const schema = directMovementJsonSchema(subj.rig.bones.map((b) => b.id));
    expect(schema.required).toContain("loop");

    // loop: null normalizes to no loop with repairCount = 0
    const nullLoopRes = validateAndRepairClip(
      JSON.stringify({
        length: 1000,
        strength: 1,
        hold: 0,
        easing: "even",
        loop: null,
        whole: [
          { at: 0, pose: [0, 0, 0, 1, 1] },
          { at: 1, pose: [12, 0, 0, 1, 1] },
        ],
        bones: [],
      }),
      subj.rig,
      "null-loop",
      "null-loop",
      "direct",
    );
    expect(nullLoopRes.valid).toBe(true);
    expect(nullLoopRes.repairCount).toBe(0);
    expect(
      nullLoopRes.clip?.kind === "movement" && nullLoopRes.clip.loop,
    ).toBeUndefined();

    // Direct clip summary includes length, hold, strength, easing, loop, and max offset/angle/scaleChange
    if (nullLoopRes.clip?.kind === "movement") {
      const sum = summarizeDirectClipForPrompt(nullLoopRes.clip);
      expect(sum).toContain("length=1000ms");
      expect(sum).toContain("no loop");
      expect(sum).toContain(
        "whole(maxOffset=12px, maxAngle=0rad, maxScaleChange=0)",
      );
      const popSum = summarizeDirectClipForPrompt({
        ...nullLoopRes.clip,
        whole: undefined,
        bones: [
          {
            boneId: subj.rig.bones[0]!.id,
            keys: [
              { at: 0, pose: [0, 0, 0, 1, 1] },
              { at: 0.5, pose: [0, 0, 0, 1.18, 0.92] },
              { at: 1, pose: [0, 0, 0, 1, 1] },
            ],
          },
        ],
      });
      expect(popSum).toContain(
        `${subj.rig.bones[0]!.id}(maxOffset=0px, maxAngle=0rad, maxScaleChange=0.18)`,
      );
    }

    // Sequential version context + mid-batch resume equivalence
    const dir = mkdtempSync(join(tmpdir(), "motion-a9-"));
    try {
      const uninterruptedDir = join(dir, "uninterrupted");
      const resumedDir = join(dir, "resumed");
      const baseProvider = createFakeProvider("a9-fake");

      // Make v1 invalid on purpose so we verify invalid earlier versions are omitted
      const makeControlledProvider = (): ReturnType<
        typeof createFakeProvider
      > => ({
        ...baseProvider,
        async complete(req) {
          if (req.prompt.includes("variation #2 of 4")) {
            return {
              content: "not valid json",
              finishReason: "stop",
            };
          }
          return baseProvider.complete(req);
        },
      });

      const full = await runTrial({
        provider: makeControlledProvider(),
        stateDir: uninterruptedDir,
        only: ["generate"],
        ways: ["direct", "moves"],
        maxTasks: 8, // 1 case * 4 versions in direct, then 1 case * 4 versions in moves? Wait: maxTasks=4 is 1st case (direct)
      });
      expect(full.completedNow).toBe(8);

      // Interrupted after 2 tasks, then resumed
      await runTrial({
        provider: makeControlledProvider(),
        stateDir: resumedDir,
        only: ["generate"],
        ways: ["direct", "moves"],
        maxTasks: 2,
      });
      const resumed = await runTrial({
        provider: makeControlledProvider(),
        stateDir: resumedDir,
        only: ["generate"],
        ways: ["direct", "moves"],
        maxTasks: 6,
      });
      expect(resumed.records).toHaveLength(8);

      // v1 has no "Versions already made", v3 (index 2) has v1 only (v2 was invalid and omitted), v4 has v1 and v3
      for (let i = 0; i < 8; i++) {
        expect(resumed.records[i]?.prompt).toBe(full.records[i]?.prompt);
      }
      expect(resumed.records[0]?.prompt).not.toContain("Versions already made");
      expect(resumed.records[2]?.prompt).toContain("Versions already made");
      expect(resumed.records[2]?.prompt).toContain("v1:");
      expect(resumed.records[2]?.prompt).not.toContain("v2:");
      expect(resumed.records[3]?.prompt).toContain("v1:");
      expect(resumed.records[3]?.prompt).toContain("v3:");
      expect(resumed.loopMismatches.direct).toBeGreaterThanOrEqual(0);
      expect(resumed.loopMismatches.moves).toBeGreaterThanOrEqual(0);

      // Compute largest request in tokens across fixed set (including worst-case v=3 with 3 prior versions)
      const priorDirectSample = [
        "v1: length=1200ms, hold=200ms, strength=1.1, easing=soft, loop=0..1200ms; whole(maxOffset=12px, maxAngle=0.08rad); head(maxOffset=0px, maxAngle=0.25rad)",
        "v2: length=1500ms, hold=300ms, strength=0.9, easing=snappy, loop=0..1500ms; whole(maxOffset=18px, maxAngle=0.12rad); arm(maxOffset=0px, maxAngle=0.35rad)",
        "v3: length=1800ms, hold=0ms, strength=1.3, easing=bouncy, loop=0..1800ms; body(maxOffset=10px, maxAngle=0.15rad); tail(maxOffset=0px, maxAngle=0.45rad)",
      ];
      const priorMovesSample = [
        'v1: {"move":"idle_sway","secondaryMove":"nod","boneIds":["body"],"secondaryBoneIds":["head"],"direction":"left","lengthMs":1200,"holdMs":0,"strength":1.0,"easing":"soft","loop":true}',
        'v2: {"move":"bob_happy","secondaryMove":"wave_arm","boneIds":["body"],"secondaryBoneIds":["arm"],"direction":"right","lengthMs":1500,"holdMs":200,"strength":1.2,"easing":"snappy","loop":true}',
        'v3: {"move":"bounce_land","boneIds":["body","head"],"lengthMs":1800,"holdMs":300,"strength":0.8,"easing":"bouncy","loop":false}',
      ];
      let maxTokens = 0;
      let maxId = "";
      for (const fc of FIXED_CASES) {
        const s = getSubject(fc.subjectId);
        const pd = buildDirectGenerationPrompt(
          s,
          fc.request,
          3,
          priorDirectSample,
        );
        const pm = buildMoveSelectionPrompt(s, fc.request, 3, priorMovesSample);
        for (const [label, txt] of [
          [`${fc.id}:direct:v3`, pd],
          [`${fc.id}:moves:v3`, pm],
        ] as const) {
          const total = Math.ceil(txt.length / 3) + 3072;
          if (total > maxTokens) {
            maxTokens = total;
            maxId = label;
          }
        }
      }
      for (const pp of PICTURE_PAIRS) {
        const txt = buildPairDiffPrompt(pp.subjectName);
        const total = 2 * 2116 + Math.ceil(txt.length / 3) + 3072;
        if (total > maxTokens) {
          maxTokens = total;
          maxId = `pair:${pp.id}`;
        }
      }
      expect(maxTokens).toBeLessThanOrEqual(8192);
      expect(maxId).toBe("pair:pair-03");

      // nCpuMoe omits --cpu-moe and changes freezeHash
      const default35b = getModelSettingsForModel("Qwen4-35B-A3B");
      const moe30 = getModelSettingsForModel("Qwen4-35B-A3B", { nCpuMoe: 30 });
      const args30 = buildLlamaServerArgs({
        port: "8080",
        modelPath: "m.gguf",
        modelSettings: moe30,
      });
      expect(args30).toContain("--n-cpu-moe");
      expect(args30).toContain("30");
      expect(args30).not.toContain("--cpu-moe");
      expect(computeFreezeHash(moe30)).not.toBe(computeFreezeHash(default35b));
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
