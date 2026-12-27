import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync, gunzipSync } from "node:zlib";
import { z } from "zod";
import {
  Clip as ClipSchema,
  readMotion,
  type Clip,
  type MotionDocument,
} from "@slotbench/motion";
import { CHANGE_REQUESTS, FIXED_CASES, PICTURE_PAIRS } from "./fixed-set.js";
import { MOVE_CATALOG, MOVE_NAMES } from "./moves.js";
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
  validateAndRepairClip,
} from "./scoring.js";
import { getSubject, subjectImageAbsPath, SUBJECTS } from "./subjects.js";
import type { CaseRecord, GenerationWay } from "./types.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const RULES_PATH = join(
  HERE,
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
  "MEASUREMENT_RULES.md",
);

export function computeFreezeHash(): string {
  const rulesText = existsSync(RULES_PATH)
    ? readFileSync(RULES_PATH, "utf8")
    : "";
  const payload = {
    subjects: SUBJECTS.map((s) => ({
      id: s.id,
      kind: s.kind,
      bbox: s.bbox,
      markedJoints: s.markedJoints,
      bones: s.rig.bones,
      partsCount: s.rig.parts.length,
    })),
    cases: FIXED_CASES,
    changes: CHANGE_REQUESTS.map((c) => ({
      id: c.id,
      kind: c.kind,
      targetClipId: c.targetClipId,
      request: c.request,
      checks: c.checks,
      allowedFields: c.allowedFields,
      baseDocument: c.baseDocument,
    })),
    pairs: PICTURE_PAIRS,
    moves: MOVE_NAMES.map((m) => [m, MOVE_CATALOG[m]]),
    schemas: {
      direct: directMovementJsonSchema(["root"]),
      moves: moveSelectionJsonSchema(["root"]),
      joints: jointsJsonSchema(["root"]),
      pairDiff: pictureDiffJsonSchema,
    },
    rulesText,
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

export async function sha256File(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
    stream.on("error", reject);
  });
}

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 4, "ascii");
  Buffer.from(data).copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function encodeRgbaPng(
  width: number,
  height: number,
  rgba: Uint8Array,
): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const stride = width * 4;
  const raw = Buffer.alloc(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + stride)] = 0; // filter None
    Buffer.from(rgba.subarray(y * stride, (y + 1) * stride)).copy(
      raw,
      y * (1 + stride) + 1,
    );
  }
  const idat = deflateSync(raw, { level: 6 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function toImageDataUrl(imagePath: string): string {
  if (imagePath.toLowerCase().endsWith(".png")) {
    return `data:image/png;base64,${readFileSync(imagePath).toString("base64")}`;
  }
  const name = basename(imagePath, ".webp");
  const fixtureGz = join(HERE, "..", "fixtures", `${name}.rgba.gz`);
  if (existsSync(fixtureGz)) {
    const rgba = new Uint8Array(gunzipSync(readFileSync(fixtureGz)));
    return `data:image/png;base64,${encodeRgbaPng(768, 768, rgba).toString("base64")}`;
  }
  const py =
    "C:\\ComfyUI\\ComfyUI_windows_portable\\python_embeded\\python.exe";
  if (existsSync(py)) {
    const cacheDir = join(tmpdir(), "animatica-motion-png-cache");
    mkdirSync(cacheDir, { recursive: true });
    const hash = createHash("sha256")
      .update(readFileSync(imagePath))
      .digest("hex")
      .slice(0, 16);
    const outPng = join(cacheDir, `${basename(imagePath)}-${hash}.png`);
    if (!existsSync(outPng)) {
      execFileSync(py, [
        "-c",
        "import sys; from PIL import Image; Image.open(sys.argv[1]).convert('RGBA').save(sys.argv[2], 'PNG')",
        imagePath,
        outPng,
      ]);
    }
    return `data:image/png;base64,${readFileSync(outPng).toString("base64")}`;
  }
  return `data:image/webp;base64,${readFileSync(imagePath).toString("base64")}`;
}

export type ModelResponse = {
  content: string;
  finishReason?: string;
};

export type ModelProvider = {
  id: string;
  modelFileHash: string;
  complete(args: {
    prompt: string;
    seed: number;
    jsonSchema: Record<string, unknown>;
    imagePaths?: readonly string[];
    timeoutMs?: number;
  }): Promise<ModelResponse>;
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
        return Promise.resolve({
          content: JSON.stringify({ joints }),
          finishReason: "stop",
        });
      }
      if (prompt.includes("Compare the two attached images")) {
        const pair = PICTURE_PAIRS.find((p) =>
          prompt.includes(`"${p.subjectName}"`),
        );
        return Promise.resolve({
          content: JSON.stringify({
            changes: pair ? [...pair.listedChanges] : ["visible color change"],
          }),
          finishReason: "stop",
        });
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
                prompt.includes("two and a half seconds")
              )
                clip.length = 2400;
              else if (prompt.includes("half the duration")) clip.length = 600;
              else if (prompt.includes("two thirds of the time"))
                clip.length = 750;
              if (prompt.includes("around half a second")) clip.hold = 500;
              if (prompt.includes("Remove the hold")) clip.hold = 0;
              if (prompt.includes("Double the hold time")) clip.hold = 600;
              if (prompt.includes("about 400 ms")) clip.hold = 400;
              if (prompt.includes("noticeably stronger")) clip.strength = 1.6;
              if (
                prompt.includes("strength to about half") ||
                prompt.includes("half strength")
              )
                clip.strength = 0.5;
              if (prompt.includes("bouncy")) clip.easing = "bouncy";
              if (prompt.includes("snappy")) clip.easing = "snappy";
              if (prompt.includes("steady even")) clip.easing = "even";
              if (prompt.includes("loop continuously"))
                clip.loop = { start: 0, end: 1200 };
              if (prompt.includes("Stop looping")) delete clip.loop;
              if (prompt.includes("loop span to about two thirds"))
                clip.loop = { start: 0, end: 800 };
              if (prompt.includes("jump noticeably higher")) {
                clip.whole = [
                  { at: 0, pose: [0, 0, 0, 1, 1] },
                  { at: 0.5, pose: [0, -48, 0, 1.05, 1.05] },
                  { at: 1, pose: [0, 0, 0, 1, 1] },
                ];
              }
              if (prompt.includes("bigger celebratory scale pop")) {
                clip.whole = [
                  { at: 0, pose: [0, 0, 0, 1, 1] },
                  { at: 0.5, pose: [0, -16, 0, 1.25, 1.25] },
                  { at: 1, pose: [0, 0, 0, 1, 1] },
                ];
              }
              if (prompt.includes("without changing the housing")) {
                clip.bones = clip.bones.map((b) =>
                  b.boneId === "tassel"
                    ? {
                        ...b,
                        keys: [
                          { at: 0, pose: [0, 0, 0, 1, 1] },
                          { at: 0.5, pose: [0, 0, 0.65, 1, 1] },
                          { at: 1, pose: [0, 0, 0, 1, 1] },
                        ],
                      }
                    : b,
                );
              }
              if (prompt.includes("without changing the tassel")) {
                clip.bones = clip.bones.map((b) =>
                  b.boneId === "housing"
                    ? {
                        ...b,
                        keys: [
                          { at: 0, pose: [0, 0, 0, 1, 1] },
                          { at: 0.5, pose: [0, 0, 0.55, 1, 1] },
                          { at: 1, pose: [0, 0, 0, 1, 1] },
                        ],
                      }
                    : b,
                );
              }
              if (prompt.includes("without changing the canopy")) {
                clip.bones = clip.bones.map((b) =>
                  b.boneId === "trunk"
                    ? {
                        ...b,
                        keys: [
                          { at: 0, pose: [0, 0, 0, 1, 1] },
                          { at: 0.5, pose: [0, 0, 0.5, 1, 1] },
                          { at: 1, pose: [0, 0, 0, 1, 1] },
                        ],
                      }
                    : b,
                );
              }
              if (prompt.includes("without changing the chest base")) {
                clip.bones = clip.bones.map((b) =>
                  b.boneId === "lid"
                    ? {
                        ...b,
                        keys: [
                          { at: 0, pose: [0, 0, 0, 1, 1] },
                          { at: 0.5, pose: [0, 0, 0.7, 1, 1] },
                          { at: 1, pose: [0, 0, 0, 1, 1] },
                        ],
                      }
                    : b,
                );
              }
            } else if (clip.kind === "effect") {
              if (clip.recipe.kind === "particles") {
                if (prompt.includes("cutting gravity in half"))
                  clip.recipe.gravity = 210;
                if (prompt.includes("rise roughly twice as fast"))
                  clip.recipe.gravity = -160;
                if (
                  prompt.includes("Double the coin burst count") &&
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
                if (prompt.includes("shine gold")) clip.recipe.color = 0xffd43b;
              } else if (clip.recipe.kind === "glow") {
                if (prompt.includes("wider and softer")) {
                  clip.recipe.radius = 36;
                  clip.recipe.opacity = 0.4;
                }
              }
            }
            return Promise.resolve({
              content: JSON.stringify(clip),
              finishReason: "stop",
            });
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
        return Promise.resolve({
          content: JSON.stringify({
            move,
            boneIds: [boneIds[boneIds.length - 1] ?? boneIds[0]!],
            lengthMs: 900 + version * 350,
            holdMs: version * 100,
            strength: 0.7 + version * 0.25,
            easing: (["soft", "bouncy", "snappy", "even"] as const)[version]!,
            loop: prompt.includes("looping"),
          }),
          finishReason: "stop",
        });
      }
      const amp = 0.15 + version * 0.2;
      const dy = -10 - version * 14;
      return Promise.resolve({
        content: JSON.stringify({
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
        finishReason: "stop",
      });
    },
  };
}

export async function createLlamaProvider(args: {
  modelId: string;
  modelPath: string;
  expectedSha256?: string;
  baseUrl?: string;
}): Promise<ModelProvider> {
  const baseUrl = args.baseUrl ?? "http://127.0.0.1:8080";
  const modelFileHash = await sha256File(args.modelPath);
  if (
    args.expectedSha256 &&
    modelFileHash.toLowerCase() !== args.expectedSha256.toLowerCase()
  ) {
    throw new Error(
      `Model SHA-256 mismatch for ${args.modelPath}: got ${modelFileHash}, expected ${args.expectedSha256}`,
    );
  }

  return {
    id: args.modelId,
    modelFileHash,
    async complete({
      prompt,
      seed,
      jsonSchema,
      imagePaths,
      timeoutMs = 45_000,
    }) {
      const contentParts: (
        | { type: "image_url"; image_url: { url: string } }
        | { type: "text"; text: string }
      )[] = [];
      for (const imgPath of imagePaths ?? []) {
        contentParts.push({
          type: "image_url",
          image_url: { url: toImageDataUrl(imgPath) },
        });
      }
      contentParts.push({ type: "text", text: prompt });

      const res = await fetch(`${baseUrl}/v1/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({
          model: args.modelId,
          seed,
          temperature: 0.2,
          messages: [{ role: "user", content: contentParts }],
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
              finish_reason: z.string().optional(),
              message: z.object({ content: z.string().optional() }).optional(),
            }),
          )
          .optional(),
      });
      const data = ChatSchema.parse(await res.json());
      const first = data.choices?.[0];
      return {
        content: first?.message?.content ?? "",
        ...(first?.finish_reason ? { finishReason: first.finish_reason } : {}),
      };
    },
  };
}

export type RunOptions = {
  provider: ModelProvider;
  stateDir: string;
  budgetMinutes?: number;
  maxTasks?: number;
  requestTimeoutMs?: number;
  coldStartBeginMs?: number;
  now?: () => number;
  ways?: readonly GenerationWay[];
  only?: readonly ("generate" | "change" | "joints" | "pair-diff")[];
};

export type RunSummary = {
  freezeHash: string;
  completedNow: number;
  totalCompleted: number;
  stoppedByBudget: boolean;
  records: CaseRecord[];
};

const CaseRecordSchema = z.object({
  freezeHash: z.string(),
  taskId: z.string(),
  taskKind: z.enum(["generate", "change", "joints", "pair-diff"]),
  modelId: z.string(),
  modelFileHash: z.string(),
  way: z.enum(["direct", "moves"]).optional(),
  caseId: z.string().optional(),
  versionIndex: z.number().optional(),
  seed: z.number(),
  timestamp: z.string(),
  prompt: z.string(),
  imageHashes: z
    .array(z.object({ path: z.string(), sha256: z.string() }))
    .optional(),
  rawResponse: z.string(),
  repairedResponse: z.string().optional(),
  repairCount: z.number(),
  elapsedMs: z.number(),
  batchWarmMs: z.number().optional(),
  batchColdMs: z.number().optional(),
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
  const now = options.now ?? Date.now;
  const freezeHash = computeFreezeHash();
  mkdirSync(options.stateDir, { recursive: true });
  const logPath = join(options.stateDir, "results.jsonl");
  const existing = loadCompletedRecords(options.stateDir);
  for (const rec of existing) {
    if (rec.freezeHash !== freezeHash) {
      throw new Error(
        `Freeze hash mismatch in ${logPath}: recorded ${rec.freezeHash}, current ${freezeHash}. Refusing to continue.`,
      );
    }
  }
  const doneIds = new Set(existing.map((r) => r.taskId));

  const ways = options.ways ?? (["direct", "moves"] as const);
  const only = new Set(
    options.only ?? ["generate", "change", "joints", "pair-diff"],
  );
  const deadlineMs =
    options.budgetMinutes !== undefined
      ? now() + options.budgetMinutes * 60_000
      : Infinity;

  type QueuedTask = {
    taskId: string;
    taskKind: CaseRecord["taskKind"];
    way?: GenerationWay;
    caseId?: string;
    versionIndex?: number;
    seed: number;
    prompt: string;
    imagePaths?: readonly string[];
    jsonSchema: Record<string, unknown>;
    runVerify: (raw: string) => {
      valid: boolean;
      repairCount: number;
      repairedResponse?: string;
      error?: string;
      parsedClip?: Clip;
    };
  };

  type TaskBatch = {
    isGenerateBatch: boolean;
    tasks: QueuedTask[];
  };

  const batches: TaskBatch[] = [];

  if (only.has("generate")) {
    for (const way of ways) {
      for (const c of FIXED_CASES) {
        const subject = getSubject(c.subjectId);
        const boneIds = subject.rig.bones.map((b) => b.id);
        const batchTasks: QueuedTask[] = [];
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
          batchTasks.push({
            taskId,
            taskKind: "generate",
            way,
            caseId: c.id,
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
        if (batchTasks.length > 0) {
          batches.push({ isGenerateBatch: true, tasks: batchTasks });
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
      batches.push({
        isGenerateBatch: false,
        tasks: [
          {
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
                  error:
                    err instanceof Error ? err.message : "Change parse error",
                };
              }
            },
          },
        ],
      });
    }
  }

  if (only.has("joints")) {
    for (const subj of SUBJECTS) {
      const taskId = `joints:${options.provider.id}:${subj.id}`;
      if (doneIds.has(taskId)) continue;
      const prompt = buildJointsPrompt(subj);
      const boneNames = subj.rig.bones.map((b) => b.name);
      const imgPath = subjectImageAbsPath(subj.imageRelPath);
      batches.push({
        isGenerateBatch: false,
        tasks: [
          {
            taskId,
            taskKind: "joints",
            seed: 3000 + SUBJECTS.indexOf(subj),
            prompt,
            imagePaths: [imgPath],
            jsonSchema: jointsJsonSchema(boneNames),
            runVerify: (raw) => {
              try {
                const parsed = z
                  .object({
                    joints: z.array(
                      z.object({
                        name: z.string(),
                        x: z.number(),
                        y: z.number(),
                      }),
                    ),
                  })
                  .parse(JSON.parse(raw));
                const res = scoreJoints(
                  subj.markedJoints,
                  parsed.joints,
                  subj.baselineJoints,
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
                  error:
                    err instanceof Error ? err.message : "Joints parse error",
                };
              }
            },
          },
        ],
      });
    }
  }

  if (only.has("pair-diff")) {
    for (const pair of PICTURE_PAIRS) {
      const taskId = `pair:${options.provider.id}:${pair.id}`;
      if (doneIds.has(taskId)) continue;
      const prompt = buildPairDiffPrompt(pair.subjectName);
      const beforePath = subjectImageAbsPath(pair.beforeRelPath);
      const afterPath = subjectImageAbsPath(pair.afterRelPath);
      batches.push({
        isGenerateBatch: false,
        tasks: [
          {
            taskId,
            taskKind: "pair-diff",
            seed: 4000 + PICTURE_PAIRS.indexOf(pair),
            prompt,
            imagePaths: [beforePath, afterPath],
            jsonSchema: pictureDiffJsonSchema,
            runVerify: (raw) => {
              try {
                const parsed = z
                  .object({ changes: z.array(z.string()) })
                  .parse(JSON.parse(raw));
                return { valid: parsed.changes.length > 0, repairCount: 0 };
              } catch (err) {
                return {
                  valid: false,
                  repairCount: 0,
                  error:
                    err instanceof Error
                      ? err.message
                      : "Pair diff parse error",
                };
              }
            },
          },
        ],
      });
    }
  }

  let completedNow = 0;
  let stoppedByBudget = false;
  let coldClockConsumed = false;
  const newRecords: CaseRecord[] = [];

  for (const batch of batches) {
    if (
      now() >= deadlineMs ||
      (options.maxTasks !== undefined && completedNow >= options.maxTasks)
    ) {
      stoppedByBudget = true;
      break;
    }

    const batchStartMs = now();
    const batchRecords: CaseRecord[] = [];

    for (const task of batch.tasks) {
      if (options.maxTasks !== undefined && completedNow >= options.maxTasks) {
        stoppedByBudget = true;
        break;
      }

      const imageHashes = task.imagePaths
        ? await Promise.all(
            task.imagePaths.map(async (p) => ({
              path: p,
              sha256: await sha256File(p),
            })),
          )
        : undefined;

      const t0 = now();
      let rawResponse = "";
      let valid = false;
      let repairCount = 0;
      let repairedResponse: string | undefined;
      let error: string | undefined;
      let parsedClip: Clip | undefined;

      try {
        const res = await options.provider.complete({
          prompt: task.prompt,
          seed: task.seed,
          jsonSchema: task.jsonSchema,
          ...(task.imagePaths ? { imagePaths: task.imagePaths } : {}),
          ...(options.requestTimeoutMs !== undefined
            ? { timeoutMs: options.requestTimeoutMs }
            : {}),
        });
        rawResponse = res.content;
        if (res.finishReason === "length") {
          error = "Response truncated (finish_reason=length)";
        } else {
          const verification = task.runVerify(rawResponse);
          valid = verification.valid;
          repairCount = verification.repairCount;
          repairedResponse = verification.repairedResponse;
          error = verification.error;
          parsedClip = verification.parsedClip;
        }
      } catch (err) {
        valid = false;
        error = err instanceof Error ? err.message : "Provider request failed";
      }

      const elapsedMs = now() - t0;
      const record: CaseRecord = {
        freezeHash,
        taskId: task.taskId,
        taskKind: task.taskKind,
        modelId: options.provider.id,
        modelFileHash: options.provider.modelFileHash,
        ...(task.way ? { way: task.way } : {}),
        ...(task.caseId ? { caseId: task.caseId } : {}),
        ...(task.versionIndex !== undefined
          ? { versionIndex: task.versionIndex }
          : {}),
        seed: task.seed,
        timestamp: new Date(now()).toISOString(),
        prompt: task.prompt,
        ...(imageHashes ? { imageHashes } : {}),
        rawResponse,
        ...(repairedResponse ? { repairedResponse } : {}),
        repairCount,
        elapsedMs,
        valid,
        ...(error ? { error } : {}),
        ...(parsedClip ? { parsedClip } : {}),
      };
      batchRecords.push(record);
      completedNow++;
    }

    const batchEndMs = now();
    const batchWarmMs = batch.isGenerateBatch
      ? batchEndMs - batchStartMs
      : undefined;
    const batchColdMs =
      batch.isGenerateBatch &&
      !coldClockConsumed &&
      options.coldStartBeginMs !== undefined
        ? batchEndMs - options.coldStartBeginMs
        : undefined;
    if (batchColdMs !== undefined) coldClockConsumed = true;

    for (const rec of batchRecords) {
      const finalRec: CaseRecord = {
        ...rec,
        ...(batchWarmMs !== undefined ? { batchWarmMs } : {}),
        ...(batchColdMs !== undefined ? { batchColdMs } : {}),
      };
      appendFileSync(logPath, JSON.stringify(finalRec) + "\n", "utf8");
      newRecords.push(finalRec);
    }

    if (stoppedByBudget) break;
  }

  return {
    freezeHash,
    completedNow,
    totalCompleted: existing.length + completedNow,
    stoppedByBudget,
    records: [...existing, ...newRecords],
  };
}
