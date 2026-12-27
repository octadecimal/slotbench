import { createServer } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
import { clipsDifferVisibly } from "./rasterizer.js";
import {
  computeFreezeHash,
  createFakeProvider,
  createLlamaProvider,
  DEFAULT_MODEL_SETTINGS,
  getOrComputeModelHash,
  handoffAndLoadModel,
  runTrial,
  sha256File,
} from "./runner.js";
import {
  scoreChangeRequest,
  scoreFourVersionsDifferVisibly,
  scoreJoints,
  scorePicturePairsTotal,
  validateAndRepairClip,
} from "./scoring.js";
import { getSubject, SUBJECTS, subjectTextures } from "./subjects.js";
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
        ...p.listedChanges.map((text) => ({
          text,
          verdict: "right-listed" as const,
          reason: "observed in pair",
        })),
        {
          text: "extra true detail",
          verdict: "right-unlisted" as const,
          reason: "visible but unlisted",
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
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
