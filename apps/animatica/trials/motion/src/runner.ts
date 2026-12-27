import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  Clip as ClipSchema,
  readMotion,
  type Clip,
  type MotionDocument,
} from "@slotbench/motion";
import { CHANGE_REQUESTS, FIXED_CASES, PICTURE_PAIRS } from "./fixed-set.js";
import { MOVE_NAMES } from "./moves.js";
import {
  buildChangePrompt,
  buildDirectGenerationPrompt,
  buildJointsPrompt,
  buildMoveSelectionPrompt,
  buildPairDiffPrompt,
} from "./prompts.js";
import {
  directMovementJsonSchema,
  jointsJsonSchema,
  moveSelectionJsonSchema,
  pictureDiffJsonSchema,
} from "./schemas.js";
import {
  scoreChangeRequest,
  scoreJoints,
  scorePicturePair,
  validateAndRepairClip,
} from "./scoring.js";
import { getSubject, SUBJECTS } from "./subjects.js";
import type { CaseRecord, GenerationWay } from "./types.js";

export type ModelProvider = {
  id: string;
  modelFileHash: string;
  complete(args: {
    prompt: string;
    seed: number;
    jsonSchema: Record<string, unknown>;
    imagePaths?: readonly string[];
  }): Promise<string>;
};

export function createFakeProvider(modelId = "fake-model-v1"): ModelProvider {
  const modelFileHash = createHash("sha256").update(modelId).digest("hex");
  return {
    id: modelId,
    modelFileHash,
    complete({ prompt, seed }) {
      if (prompt.includes("Locate the anatomical joint pivots")) {
        const subj = SUBJECTS.find((s) =>
          prompt.includes(`Subject: ${s.name}`),
        );
        const joints = (subj ?? SUBJECTS[0]!).markedJoints.map((j, idx) => ({
          name: j.name,
          x: j.joint.x + ((seed + idx) % 7) - 3,
          y: j.joint.y + ((seed + idx) % 7) - 3,
        }));
        return Promise.resolve(JSON.stringify({ joints }));
      }
      if (prompt.includes("Compare the two images")) {
        const pair = PICTURE_PAIRS.find((p) =>
          prompt.includes(`"${p.subjectName}"`),
        );
        return Promise.resolve(
          JSON.stringify({
            changes: pair ? [...pair.listedChanges] : ["visible color change"],
          }),
        );
      }
      if (prompt.includes("You are editing one existing animation clip")) {
        const match = /Current clip JSON:\n([^\n]+)/.exec(prompt);
        if (match?.[1]) {
          const parsed: unknown = JSON.parse(match[1]);
          const clipRes = ClipSchema.safeParse(parsed);
          if (clipRes.success) {
            const clip = structuredClone(clipRes.data);
            if (clip.kind === "movement") {
              if (
                prompt.includes("twice as long") ||
                prompt.includes("2200 ms")
              )
                clip.length = 2400;
              else if (
                prompt.includes("half the duration") ||
                prompt.includes("under 750 ms")
              )
                clip.length = 600;
              if (prompt.includes("at least 500 ms")) clip.hold = 550;
              if (prompt.includes("Remove the hold")) clip.hold = 0;
              if (prompt.includes("600 ms")) clip.hold = 600;
              if (prompt.includes("400 ms hold")) clip.hold = 400;
              if (
                prompt.includes("1.6 strength") ||
                prompt.includes("1.5 strength")
              )
                clip.strength = 1.6;
              if (
                prompt.includes("strength to half") ||
                prompt.includes("below 0.5")
              )
                clip.strength = 0.45;
              if (prompt.includes("bouncy")) clip.easing = "bouncy";
              if (prompt.includes("snappy")) clip.easing = "snappy";
              if (prompt.includes("even linear")) clip.easing = "even";
              if (prompt.includes("loop continuously"))
                clip.loop = { start: 0, end: 1200 };
              if (prompt.includes("Stop looping")) delete clip.loop;
              if (prompt.includes("under 900 ms"))
                clip.loop = { start: 0, end: 800 };
              if (prompt.includes("dy < -35")) {
                clip.whole = [
                  { at: 0, pose: [0, 0, 0, 1, 1] },
                  { at: 0.5, pose: [0, -45, 0, 1.05, 1.05] },
                  { at: 1, pose: [0, 0, 0, 1, 1] },
                ];
              }
              if (prompt.includes("> 1.15")) {
                clip.whole = [
                  { at: 0, pose: [0, 0, 0, 1, 1] },
                  { at: 0.5, pose: [0, -16, 0, 1.2, 1.2] },
                  { at: 1, pose: [0, 0, 0, 1, 1] },
                ];
              }
              if (prompt.includes("radians")) {
                clip.bones = clip.bones.map((b) => ({
                  ...b,
                  keys: [
                    { at: 0, pose: [0, 0, 0, 1, 1] },
                    { at: 0.5, pose: [0, 0, 0.65, 1, 1] },
                    { at: 1, pose: [0, 0, 0, 1, 1] },
                  ],
                }));
              }
            } else if (clip.kind === "effect") {
              if (clip.recipe.kind === "particles") {
                if (prompt.includes("cutting gravity in half"))
                  clip.recipe.gravity = 210;
                if (prompt.includes("negative gravity"))
                  clip.recipe.gravity = -180;
                if (
                  prompt.includes("burst count to 80") &&
                  clip.recipe.emission.kind === "burst"
                ) {
                  clip.recipe.emission.count = 80;
                }
                if (
                  prompt.includes("twice as many sparkles") &&
                  clip.recipe.emission.kind === "stream"
                ) {
                  clip.recipe.emission.rate = 50;
                }
              } else if (clip.recipe.kind === "sheen") {
                if (prompt.includes("twice as fast")) clip.recipe.period = 600;
                if (prompt.includes("gold (0xffd43b)"))
                  clip.recipe.color = 0xffd43b;
              } else if (clip.recipe.kind === "glow") {
                if (prompt.includes("radius > 30")) clip.recipe.radius = 36;
                if (prompt.includes("opacity < 0.5")) clip.recipe.opacity = 0.4;
              }
            }
            return Promise.resolve(JSON.stringify(clip));
          }
        }
      }
      const subj =
        SUBJECTS.find((s) => prompt.includes(`Subject: ${s.name}`)) ??
        SUBJECTS[0]!;
      const boneIds = subj.rig.bones.map((b) => b.id);
      const version = seed % 4;
      if (prompt.includes("choosing from a library")) {
        const move = MOVE_NAMES[(seed + version * 3) % MOVE_NAMES.length]!;
        return Promise.resolve(
          JSON.stringify({
            move,
            boneIds: [boneIds[boneIds.length - 1] ?? boneIds[0]!],
            lengthMs: 900 + version * 350,
            holdMs: version * 100,
            strength: 0.7 + version * 0.25,
            easing: (["soft", "bouncy", "snappy", "even"] as const)[version]!,
            loop: prompt.includes("looping"),
          }),
        );
      }
      const amp = 0.15 + version * 0.2;
      const dy = -10 - version * 14;
      return Promise.resolve(
        JSON.stringify({
          length: 900 + version * 300,
          strength: 0.8 + version * 0.2,
          hold: version * 80,
          easing: (["soft", "bouncy", "snappy", "even"] as const)[version]!,
          whole: [
            { at: 0, pose: [0, 0, 0, 1, 1] },
            {
              at: 0.5,
              pose: [0, dy, amp * 0.3, 1 + version * 0.04, 1 + version * 0.04],
            },
            { at: 1, pose: [0, 0, 0, 1, 1] },
          ],
          bones: boneIds.map((boneId, idx) => ({
            boneId,
            keys: [
              { at: 0, pose: [0, 0, 0, 1, 1] },
              { at: 0.5, pose: [0, 0, amp * (idx + 1) * 0.4, 1, 1] },
              { at: 1, pose: [0, 0, 0, 1, 1] },
            ],
          })),
        }),
      );
    },
  };
}

export function createLlamaProvider(args: {
  modelId: string;
  modelPath: string;
  baseUrl?: string;
}): ModelProvider {
  const baseUrl = args.baseUrl ?? "http://127.0.0.1:8080";
  const hash = createHash("sha256");
  const stats = statSync(args.modelPath);
  // Streamed or metadata-checked hash if large; here we hash file path + size if > 2GB or full SHA if needed
  const modelFileHash =
    stats.size > 2_000_000_000
      ? `${args.modelId}:${stats.size}`
      : hash.update(readFileSync(args.modelPath)).digest("hex");

  return {
    id: args.modelId,
    modelFileHash,
    async complete({ prompt, seed, jsonSchema }) {
      const res = await fetch(`${baseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: args.modelId,
          seed,
          temperature: 0.2,
          messages: [{ role: "user", content: prompt }],
          response_format: {
            type: "json_schema",
            json_schema: { name: "answer", strict: true, schema: jsonSchema },
          },
        }),
      });
      if (!res.ok) {
        throw new Error(`llama-server HTTP ${res.status}: ${await res.text()}`);
      }
      const ChatSchema = z.object({
        choices: z
          .array(
            z.object({
              message: z.object({ content: z.string().optional() }).optional(),
            }),
          )
          .optional(),
      });
      const data = ChatSchema.parse(await res.json());
      return data.choices?.[0]?.message?.content ?? "";
    },
  };
}

export type RunOptions = {
  provider: ModelProvider;
  stateDir: string;
  budgetMinutes?: number;
  maxTasks?: number;
  ways?: readonly GenerationWay[];
  only?: readonly ("generate" | "change" | "joints" | "pair-diff")[];
};

export type RunSummary = {
  completedNow: number;
  totalCompleted: number;
  stoppedByBudget: boolean;
  records: CaseRecord[];
};

const CaseRecordSchema = z.object({
  taskId: z.string(),
  taskKind: z.enum(["generate", "change", "joints", "pair-diff"]),
  modelId: z.string(),
  modelFileHash: z.string(),
  way: z.enum(["direct", "moves"]).optional(),
  versionIndex: z.number().optional(),
  seed: z.number(),
  timestamp: z.string(),
  prompt: z.string(),
  rawResponse: z.string(),
  repairedResponse: z.string().optional(),
  repairCount: z.number(),
  elapsedMs: z.number(),
  coldStartMs: z.number().optional(),
  valid: z.boolean(),
  error: z.string().optional(),
  parsedClip: ClipSchema.optional(),
});

export function loadCompletedRecords(stateDir: string): CaseRecord[] {
  const logPath = join(stateDir, "results.jsonl");
  if (!existsSync(logPath)) return [];
  const lines = readFileSync(logPath, "utf8")
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0);
  return lines.map((l) => CaseRecordSchema.parse(JSON.parse(l)));
}

export async function runTrial(options: RunOptions): Promise<RunSummary> {
  mkdirSync(options.stateDir, { recursive: true });
  const logPath = join(options.stateDir, "results.jsonl");
  const existing = loadCompletedRecords(options.stateDir);
  const doneIds = new Set(existing.map((r) => r.taskId));

  const ways = options.ways ?? (["direct", "moves"] as const);
  const only = new Set(
    options.only ?? ["generate", "change", "joints", "pair-diff"],
  );
  const deadlineMs =
    options.budgetMinutes !== undefined
      ? Date.now() + options.budgetMinutes * 60_000
      : Infinity;

  type QueuedTask = {
    taskId: string;
    taskKind: CaseRecord["taskKind"];
    way?: GenerationWay;
    versionIndex?: number;
    seed: number;
    prompt: string;
    jsonSchema: Record<string, unknown>;
    runVerify: (raw: string) => {
      valid: boolean;
      repairCount: number;
      repairedResponse?: string;
      error?: string;
      parsedClip?: Clip;
    };
  };

  const queue: QueuedTask[] = [];

  if (only.has("generate")) {
    for (const way of ways) {
      for (const c of FIXED_CASES) {
        const subject = getSubject(c.subjectId);
        const boneIds = subject.rig.bones.map((b) => b.id);
        for (let v = 0; v < 4; v++) {
          const taskId = `gen:${options.provider.id}:${way}:${c.id}:v${v}`;
          if (doneIds.has(taskId)) continue;
          const prompt =
            way === "direct"
              ? buildDirectGenerationPrompt(subject, c.request, v)
              : buildMoveSelectionPrompt(subject, c.request, v);
          const jsonSchema =
            way === "direct"
              ? directMovementJsonSchema(boneIds)
              : moveSelectionJsonSchema(boneIds);
          queue.push({
            taskId,
            taskKind: "generate",
            way,
            versionIndex: v,
            seed: 1000 + FIXED_CASES.indexOf(c) * 10 + v,
            prompt,
            jsonSchema,
            runVerify: (raw) => {
              const res = validateAndRepairClip(
                raw,
                subject.rig,
                `${c.id}-v${v}`,
                `${c.id}-v${v}`,
                way,
              );
              return {
                valid: res.valid,
                repairCount: res.repairCount,
                ...(res.repairedJson
                  ? { repairedResponse: res.repairedJson }
                  : {}),
                ...(res.error ? { error: res.error } : {}),
                ...(res.clip ? { parsedClip: res.clip } : {}),
              };
            },
          });
        }
      }
    }
  }

  if (only.has("change")) {
    for (const chg of CHANGE_REQUESTS) {
      const taskId = `chg:${options.provider.id}:${chg.id}`;
      if (doneIds.has(taskId)) continue;
      const targetClip = chg.baseDocument.clips.find(
        (c) => c.id === chg.targetClipId,
      )!;
      const prompt = buildChangePrompt(targetClip, chg.request);
      queue.push({
        taskId,
        taskKind: "change",
        seed: 2000 + CHANGE_REQUESTS.indexOf(chg),
        prompt,
        jsonSchema: { type: "object" },
        runVerify: (raw) => {
          try {
            const parsedClip = ClipSchema.parse(JSON.parse(raw));
            const nextDoc: MotionDocument = readMotion({
              schemaVersion: 1,
              rigs: chg.baseDocument.rigs,
              clips: chg.baseDocument.clips.map((c) =>
                c.id === chg.targetClipId ? parsedClip : c,
              ),
            });
            const score = scoreChangeRequest(chg, nextDoc);
            return {
              valid: score.passed,
              repairCount: 0,
              ...(score.passed
                ? { parsedClip }
                : { error: score.failedChecks.join("; ") }),
            };
          } catch (err) {
            return {
              valid: false,
              repairCount: 0,
              error: err instanceof Error ? err.message : "Change parse error",
            };
          }
        },
      });
    }
  }

  if (only.has("joints")) {
    for (const subj of SUBJECTS) {
      const taskId = `joints:${options.provider.id}:${subj.id}`;
      if (doneIds.has(taskId)) continue;
      const prompt = buildJointsPrompt(subj);
      const boneNames = subj.rig.bones.map((b) => b.name);
      queue.push({
        taskId,
        taskKind: "joints",
        seed: 3000 + SUBJECTS.indexOf(subj),
        prompt,
        jsonSchema: jointsJsonSchema(boneNames),
        runVerify: (raw) => {
          try {
            const parsed = z
              .object({
                joints: z.array(
                  z.object({ name: z.string(), x: z.number(), y: z.number() }),
                ),
              })
              .parse(JSON.parse(raw));
            const res = scoreJoints(
              subj.markedJoints,
              parsed.joints,
              subj.markedJoints,
              subj.bbox,
            );
            return {
              valid: Number.isFinite(res.modelMeanNorm),
              repairCount: 0,
            };
          } catch (err) {
            return {
              valid: false,
              repairCount: 0,
              error: err instanceof Error ? err.message : "Joints parse error",
            };
          }
        },
      });
    }
  }

  if (only.has("pair-diff")) {
    for (const pair of PICTURE_PAIRS) {
      const taskId = `pair:${options.provider.id}:${pair.id}`;
      if (doneIds.has(taskId)) continue;
      const prompt = buildPairDiffPrompt(pair.subjectName);
      queue.push({
        taskId,
        taskKind: "pair-diff",
        seed: 4000 + PICTURE_PAIRS.indexOf(pair),
        prompt,
        jsonSchema: pictureDiffJsonSchema,
        runVerify: (raw) => {
          try {
            const parsed = z
              .object({ changes: z.array(z.string()) })
              .parse(JSON.parse(raw));
            const res = scorePicturePair(pair, parsed.changes);
            return { valid: res.passed, repairCount: 0 };
          } catch (err) {
            return {
              valid: false,
              repairCount: 0,
              error:
                err instanceof Error ? err.message : "Pair diff parse error",
            };
          }
        },
      });
    }
  }

  let completedNow = 0;
  let stoppedByBudget = false;
  const newRecords: CaseRecord[] = [];

  for (const task of queue) {
    if (
      Date.now() >= deadlineMs ||
      (options.maxTasks !== undefined && completedNow >= options.maxTasks)
    ) {
      stoppedByBudget = true;
      break;
    }
    const t0 = Date.now();
    const rawResponse = await options.provider.complete({
      prompt: task.prompt,
      seed: task.seed,
      jsonSchema: task.jsonSchema,
    });
    const elapsedMs = Date.now() - t0;
    const verification = task.runVerify(rawResponse);
    const record: CaseRecord = {
      taskId: task.taskId,
      taskKind: task.taskKind,
      modelId: options.provider.id,
      modelFileHash: options.provider.modelFileHash,
      ...(task.way ? { way: task.way } : {}),
      ...(task.versionIndex !== undefined
        ? { versionIndex: task.versionIndex }
        : {}),
      seed: task.seed,
      timestamp: new Date().toISOString(),
      prompt: task.prompt,
      rawResponse,
      ...(verification.repairedResponse
        ? { repairedResponse: verification.repairedResponse }
        : {}),
      repairCount: verification.repairCount,
      elapsedMs,
      valid: verification.valid,
      ...(verification.error ? { error: verification.error } : {}),
      ...(verification.parsedClip
        ? { parsedClip: verification.parsedClip }
        : {}),
    };
    appendFileSync(logPath, JSON.stringify(record) + "\n", "utf8");
    newRecords.push(record);
    completedNow++;
  }

  return {
    completedNow,
    totalCompleted: existing.length + completedNow,
    stoppedByBudget,
    records: [...existing, ...newRecords],
  };
}
