import { execFileSync, execSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  closeSync,
  createReadStream,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer as createNetServer } from "node:net";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { z } from "zod";
import {
  Clip as ClipSchema,
  readMotion,
  type Clip,
  type MotionDocument,
} from "@slotbench/motion";
import { CHANGE_REQUESTS, FIXED_CASES, PICTURE_PAIRS } from "./fixed-set.js";
import {
  buildChangePrompt,
  buildDirectGenerationPrompt,
  buildJointsPrompt,
  buildMoveSelectionPrompt,
  buildPairDiffPrompt,
  summarizeDirectClipForPrompt,
} from "./prompts.js";
import { measureClipMotionFromRest } from "./rasterizer.js";
import {
  directMovementJsonSchema,
  jointsJsonSchema,
  moveSelectionJsonSchema,
  pictureDiffJsonSchema,
} from "./schemas.js";
import {
  extractCompactJson,
  requestWantsLoop,
  scaleJointsFrom1000ToPixels,
  scoreChangeRequest,
  scoreJoints,
  validateAndRepairClip,
} from "./scoring.js";
import {
  getSubject,
  subjectImageAbsPath,
  SUBJECTS,
  subjectTextures,
} from "./subjects.js";
import type { CaseRecord, GenerationWay, ModelSettings } from "./types.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC_DIR = basename(HERE) === "dist" ? join(HERE, "..", "src") : HERE;
const REPO_ROOT = join(HERE, "..", "..", "..", "..", "..");
const EVIDENCE_DIR = join(
  REPO_ROOT,
  "docs",
  "plans",
  "evidence",
  "animatica-foundation",
  "motion-trial",
);
const RULES_PATH = join(EVIDENCE_DIR, "MEASUREMENT_RULES.md");

export const DEFAULT_MODEL_SETTINGS: ModelSettings = {
  temperature: 0.2,
  maxTokens: 3072,
  ctxSize: 8192,
  thinking: false,
  gpuLayers: "all",
  parallel: 1,
  imageMinTokens: 1024,
  extraArgs: [],
};

export const MODEL_SETTINGS_PRESETS: Readonly<Record<string, ModelSettings>> = {
  "Qwen3.5-2B": {
    temperature: 0.2,
    maxTokens: 3072,
    ctxSize: 8192,
    thinking: false,
    gpuLayers: "all",
    parallel: 1,
    imageMinTokens: 1024,
    extraArgs: [],
  },
  "Qwen3-VL-8B-Instruct": {
    temperature: 0.2,
    maxTokens: 3072,
    ctxSize: 8192,
    thinking: false,
    gpuLayers: "all",
    parallel: 1,
    imageMinTokens: 1024,
    extraArgs: [],
  },
  "Qwen4-35B-A3B": {
    temperature: 0.2,
    maxTokens: 3072,
    ctxSize: 8192,
    thinking: false,
    gpuLayers: "all",
    parallel: 1,
    imageMinTokens: 1024,
    cpuMoe: true,
    extraArgs: [
      "--load-mode",
      "mmap",
      "--lazy-mode",
      "on",
      "-ot",
      "per_layer_token_embd=CPU",
      "--no-mmproj-offload",
    ],
  },
};

export function getModelSettingsForModel(
  modelId: string,
  overrides?: Partial<ModelSettings>,
): ModelSettings {
  const base = MODEL_SETTINGS_PRESETS[modelId] ?? DEFAULT_MODEL_SETTINGS;
  return {
    ...base,
    ...overrides,
  };
}

export function buildLlamaServerArgs(args: {
  port: string;
  modelPath: string;
  mmprojPath?: string;
  modelSettings: ModelSettings;
}): string[] {
  const s = args.modelSettings;
  const cmdArgs = [
    "--host",
    "127.0.0.1",
    "--port",
    args.port,
    "--model",
    args.modelPath,
    "--ctx-size",
    String(s.ctxSize),
    "--gpu-layers",
    String(s.gpuLayers),
    "--reasoning",
    s.thinking ? "on" : "off",
    "--verbosity",
    "4",
  ];
  if (s.parallel !== undefined) {
    cmdArgs.push("--parallel", String(s.parallel));
  }
  if (s.imageMinTokens !== undefined) {
    cmdArgs.push("--image-min-tokens", String(s.imageMinTokens));
  }
  if (s.nCpuMoe !== undefined) {
    cmdArgs.push("--n-cpu-moe", String(s.nCpuMoe));
  } else if (s.cpuMoe) {
    cmdArgs.push("--cpu-moe");
  }
  if (args.mmprojPath) {
    cmdArgs.push("--mmproj", args.mmprojPath);
  }
  if (s.extraArgs && s.extraArgs.length > 0) {
    cmdArgs.push(...s.extraArgs);
  }
  return cmdArgs;
}

export function normalizeTextForHash(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

const FREEZE_SOURCE_FILES = [
  "subjects.ts",
  "fixed-set.ts",
  "moves.ts",
  "prompts.ts",
  "schemas.ts",
  "scoring.ts",
  "rasterizer.ts",
  "runner.ts",
  "cli.ts",
  "types.ts",
] as const;

export function computeFreezeHash(
  modelSettings: ModelSettings = DEFAULT_MODEL_SETTINGS,
): string {
  if (!existsSync(RULES_PATH)) {
    throw new Error(`Missing required measurement rules file: ${RULES_PATH}`);
  }
  const hash = createHash("sha256");

  // Hash normalized LF bytes of all trial source files so Windows and Linux CI match.
  for (const file of FREEZE_SOURCE_FILES) {
    const p = join(SRC_DIR, file);
    if (!existsSync(p)) throw new Error(`Missing freeze source file: ${p}`);
    hash.update(`source:${file}\n`);
    hash.update(normalizeTextForHash(readFileSync(p, "utf8")), "utf8");
  }

  // Hash normalized LF bytes of measurement rules and joint baseline files.
  for (const docFile of [
    "MEASUREMENT_RULES.md",
    "JOINT_BASELINE.md",
    "baseline.json",
  ]) {
    const p = join(EVIDENCE_DIR, docFile);
    if (!existsSync(p)) throw new Error(`Missing freeze evidence file: ${p}`);
    hash.update(`doc:${docFile}\n`);
    hash.update(normalizeTextForHash(readFileSync(p, "utf8")), "utf8");
  }

  // Hash exact bytes of all subject and picture-pair WebP images.
  for (const subDir of ["subjects", "pairs"]) {
    const dir = join(EVIDENCE_DIR, subDir);
    if (!existsSync(dir)) throw new Error(`Missing image directory: ${dir}`);
    const files = readdirSync(dir)
      .filter((f) => f.endsWith(".webp"))
      .sort();
    for (const f of files) {
      hash.update(`img:${subDir}/${f}\n`);
      hash.update(readFileSync(join(dir, f)));
    }
  }

  // Hash model settings.
  hash.update(`settings:${JSON.stringify(modelSettings)}\n`);
  return hash.digest("hex");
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

const HashCacheEntrySchema = z.object({
  path: z.string(),
  size: z.number(),
  mtimeMs: z.number(),
  sha256: z.string(),
  firstAttemptSha256: z.string().optional(),
});
const HashCacheSchema = z.record(z.string(), HashCacheEntrySchema);

export function normalizeCachePath(p: string): string {
  if (/^[A-Za-z]:[\\/]/.test(p)) {
    return p.replace(/\\/g, "/").toLowerCase();
  }
  const fwd = resolve(p).replace(/\\/g, "/");
  return process.platform === "win32" ? fwd.toLowerCase() : fwd;
}

export async function getOrComputeModelHash(args: {
  modelPath: string;
  cachePath: string;
  expectedSha256?: string;
  requireCached?: boolean;
  retryOnMismatch?: boolean;
}): Promise<string> {
  const st = statSync(args.modelPath);
  const normKey = normalizeCachePath(args.modelPath);
  const cache = existsSync(args.cachePath)
    ? HashCacheSchema.parse(JSON.parse(readFileSync(args.cachePath, "utf8")))
    : {};
  const existing =
    cache[normKey] ??
    cache[args.modelPath] ??
    Object.values(cache).find((e) => normalizeCachePath(e.path) === normKey);
  if (
    existing &&
    existing.size === st.size &&
    existing.mtimeMs === st.mtimeMs
  ) {
    if (
      args.expectedSha256 &&
      existing.sha256.toLowerCase() !== args.expectedSha256.toLowerCase()
    ) {
      throw new Error(
        `Cached SHA-256 mismatch for ${args.modelPath}: got ${existing.sha256}, expected ${args.expectedSha256}`,
      );
    }
    return existing.sha256;
  }

  if (args.requireCached) {
    throw new Error(
      `Cached SHA-256 missing or stale for ${args.modelPath} in ${args.cachePath}; refusing to hash during cold run. Run --hash-models first.`,
    );
  }

  let sha256 = await sha256File(args.modelPath);
  let firstAttemptSha256: string | undefined;
  if (
    args.expectedSha256 &&
    sha256.toLowerCase() !== args.expectedSha256.toLowerCase()
  ) {
    if (args.retryOnMismatch) {
      firstAttemptSha256 = sha256;
      sha256 = await sha256File(args.modelPath);
    }
    if (sha256.toLowerCase() !== args.expectedSha256.toLowerCase()) {
      throw new Error(
        `Model SHA-256 mismatch for ${args.modelPath}: got ${sha256}, expected ${args.expectedSha256}`,
      );
    }
  }
  cache[normKey] = {
    path: normKey,
    size: st.size,
    mtimeMs: st.mtimeMs,
    sha256,
    ...(firstAttemptSha256 ? { firstAttemptSha256 } : {}),
  };
  mkdirSync(dirname(args.cachePath), { recursive: true });
  writeFileSync(args.cachePath, JSON.stringify(cache, null, 2));
  return sha256;
}

export async function handoffAndLoadModel(args: {
  comfyUrl: string;
  llamaUrl: string;
  modelId: string;
  timeoutMs?: number;
  now?: () => number;
}): Promise<{ coldStartBeginMs: number; handoffMs: number }> {
  const now = args.now ?? Date.now;
  const timeoutMs = args.timeoutMs ?? 60_000;

  const qRes = await fetch(`${args.comfyUrl}/queue`, {
    signal: AbortSignal.timeout(5000),
  });
  if (!qRes.ok) {
    throw new Error(`ComfyUI /queue check failed: HTTP ${qRes.status}`);
  }
  const q = z
    .object({
      queue_running: z.array(z.unknown()),
      queue_pending: z.array(z.unknown()),
    })
    .parse(await qRes.json());
  if (q.queue_running.length > 0 || q.queue_pending.length > 0) {
    throw new Error("ComfyUI queue is not empty; refusing to hand off GPU.");
  }

  const coldStartBeginMs = now();
  const freeRes = await fetch(`${args.comfyUrl}/free`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(15_000),
    body: JSON.stringify({ unload_models: true, free_memory: true }),
  });
  if (!freeRes.ok) {
    throw new Error(`ComfyUI /free failed: HTTP ${freeRes.status}`);
  }

  const loadRes = await fetch(`${args.llamaUrl}/models/load`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({ model: args.modelId }),
  });
  if (!loadRes.ok) {
    throw new Error(`llama-server /models/load failed: HTTP ${loadRes.status}`);
  }

  return { coldStartBeginMs, handoffMs: now() - coldStartBeginMs };
}

async function toImageDataUrl(imagePath: string): Promise<string> {
  if (imagePath.toLowerCase().endsWith(".png")) {
    return `data:image/png;base64,${readFileSync(imagePath).toString("base64")}`;
  }
  const pngBuf = await sharp(imagePath).ensureAlpha().png().toBuffer();
  return `data:image/png;base64,${pngBuf.toString("base64")}`;
}

export type ModelResponse = {
  content: string;
  finishReason?: string;
};

export type ModelProvider = {
  id: string;
  modelFileHash: string;
  modelFileHashes?: readonly { path: string; sha256: string }[] | undefined;
  modelSettings: ModelSettings;
  checkHealth?: () => Promise<boolean>;
  complete(args: {
    prompt: string;
    seed: number;
    jsonSchema: Record<string, unknown>;
    imagePaths?: readonly string[];
    timeoutMs?: number;
  }): Promise<ModelResponse>;
};

export type LlamaServerVerification = {
  thinkingOff: boolean;
  offloadedLayers: string | null;
  props: unknown;
};

export async function verifyLlamaServerState(args: {
  baseUrl: string;
  logText: string;
  modelSettings: ModelSettings;
}): Promise<LlamaServerVerification> {
  const propsRes = await fetch(`${args.baseUrl}/props`, {
    signal: AbortSignal.timeout(5000),
  });
  if (!propsRes.ok) {
    throw new Error(
      `llama-server /props check failed: HTTP ${propsRes.status}`,
    );
  }
  const props: unknown = await propsRes.json();

  const PropsSchema = z
    .object({
      default_generation_settings: z
        .object({
          params: z
            .object({
              reasoning_budget: z.number().optional(),
            })
            .passthrough()
            .optional(),
        })
        .passthrough()
        .optional(),
      chat_template_caps: z
        .object({
          supports_thinking: z.boolean().optional(),
        })
        .passthrough()
        .optional(),
      n_gpu_layers: z.number().optional(),
    })
    .passthrough();
  const parsedProps = PropsSchema.safeParse(props);

  const layerMatch =
    /offloaded\s+(\d+\/\d+)\s+layers\s+to\s+GPU/i.exec(args.logText) ??
    /n_gpu_layers\s*=\s*(\d+)/i.exec(args.logText);
  const offloadedLayers =
    layerMatch?.[1] ??
    (parsedProps.success && parsedProps.data.n_gpu_layers !== undefined
      ? String(parsedProps.data.n_gpu_layers)
      : null);

  if (args.modelSettings.gpuLayers !== 0 && offloadedLayers?.startsWith("0/")) {
    throw new Error(
      `llama-server offloaded ${offloadedLayers} layers to GPU despite gpuLayers=${String(args.modelSettings.gpuLayers)}`,
    );
  }

  const reasoningBudget = parsedProps.success
    ? parsedProps.data.default_generation_settings?.params?.reasoning_budget
    : undefined;
  const thinkingOff =
    !args.modelSettings.thinking &&
    (reasoningBudget === 0 || reasoningBudget === undefined);

  if (
    !args.modelSettings.thinking &&
    typeof reasoningBudget === "number" &&
    reasoningBudget !== 0
  ) {
    throw new Error(
      `llama-server /props reports reasoning_budget=${reasoningBudget} while thinking=false`,
    );
  }

  return { thinkingOff, offloadedLayers, props };
}

export type ThinkingProbeResult = {
  passed: boolean;
  content: string;
  reasoningContent: string;
  finishReason: string;
};

export async function probeThinkingOff(args: {
  baseUrl: string;
  modelId: string;
  modelSettings: ModelSettings;
}): Promise<ThinkingProbeResult> {
  const res = await fetch(`${args.baseUrl}/v1/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(30_000),
    body: JSON.stringify({
      model: args.modelId,
      seed: 7999,
      temperature: 0,
      max_tokens: 32,
      chat_template_kwargs: { enable_thinking: args.modelSettings.thinking },
      messages: [
        { role: "user", content: "Reply with the single word: ready." },
      ],
    }),
  });
  if (!res.ok) {
    throw new Error(`Thinking probe HTTP ${res.status}: ${await res.text()}`);
  }
  const ProbeSchema = z.object({
    choices: z
      .array(
        z.object({
          finish_reason: z.string().optional(),
          message: z
            .object({
              content: z.string().optional(),
              reasoning_content: z.string().optional(),
            })
            .optional(),
        }),
      )
      .optional(),
  });
  const data = ProbeSchema.parse(await res.json());
  const first = data.choices?.[0];
  const content = first?.message?.content ?? "";
  const reasoningContent = first?.message?.reasoning_content ?? "";
  const finishReason = first?.finish_reason ?? "unknown";
  const passed =
    content.trim().length > 0 &&
    reasoningContent.trim().length === 0 &&
    !/<think>/i.test(content) &&
    finishReason === "stop";
  if (!passed) {
    throw new Error(
      `Thinking-off probe failed for ${args.modelId}: content=${JSON.stringify(content)}, reasoning_content=${JSON.stringify(reasoningContent)}, finish_reason=${finishReason}`,
    );
  }
  return { passed, content, reasoningContent, finishReason };
}

export function createFakeProvider(
  modelId = "fake-model-v1",
  modelSettings: ModelSettings = DEFAULT_MODEL_SETTINGS,
): ModelProvider {
  const modelFileHash = createHash("sha256").update(modelId).digest("hex");
  return {
    id: modelId,
    modelFileHash,
    modelSettings,
    complete({ prompt, seed }) {
      if (prompt.includes("Locate the joint pivots")) {
        const subj = SUBJECTS.find((s) =>
          prompt.includes(`Subject: ${s.name}`),
        );
        const joints = (subj ?? SUBJECTS[0]!).markedJoints.map((j, idx) => ({
          name: j.name,
          x: Math.round(((j.joint.x + ((seed + idx) % 7) - 3) / 768) * 1000),
          y: Math.round(((j.joint.y + ((seed + idx) % 7) - 3) / 768) * 1000),
        }));
        return Promise.resolve({
          content: JSON.stringify({ joints }),
          finishReason: "stop",
        });
      }
      if (prompt.includes("Compare the two attached")) {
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
            const reqMatch = /Change request:\s*"([^"]+)"/.exec(prompt);
            const reqText = reqMatch?.[1] ?? prompt;
            const clip = structuredClone(clipRes.data);
            if (clip.kind === "movement") {
              if (
                reqText.includes("twice as long") ||
                reqText.includes("two and a half seconds")
              )
                clip.length = 2400;
              else if (reqText.includes("half the duration")) clip.length = 600;
              else if (reqText.includes("two thirds of the time"))
                clip.length = 750;
              if (reqText.includes("around half a second")) clip.hold = 500;
              if (reqText.includes("Remove the hold")) clip.hold = 0;
              if (reqText.includes("Double the hold time")) clip.hold = 600;
              if (reqText.includes("about 400 ms")) clip.hold = 400;
              if (reqText.includes("noticeably stronger")) clip.strength = 1.6;
              if (
                reqText.includes("strength to about half") ||
                reqText.includes("half strength")
              )
                clip.strength = 0.5;
              if (reqText.includes("bouncy")) clip.easing = "bouncy";
              if (reqText.includes("snappy")) clip.easing = "snappy";
              if (reqText.includes("steady even")) clip.easing = "even";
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
        const move = ["idle_breathe", "hop", "squash_stretch", "bounce_win"][
          version
        ]!;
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

export const DEFAULT_STOP_FILE = "C:\\code\\animatica-briefs\\card-stop.txt";

export class CardStopError extends Error {
  constructor(stopFile: string) {
    super(`stopped: the card is asked for (${stopFile})`);
    this.name = "CardStopError";
  }
}

export function isStopRequested(stopFile?: string): boolean {
  return Boolean(stopFile && existsSync(stopFile));
}

export function createStopAbortSignal(
  stopFile: string | undefined,
  timeoutMs: number,
  pollMs = 2000,
): { signal: AbortSignal; cleanup: () => void; wasStopped: () => boolean } {
  const controller = new AbortController();
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  if (stopFile) {
    if (existsSync(stopFile)) {
      stopped = true;
      controller.abort(new CardStopError(stopFile));
    } else {
      timer = setInterval(() => {
        if (existsSync(stopFile)) {
          stopped = true;
          controller.abort(new CardStopError(stopFile));
        }
      }, pollMs);
    }
  }
  const signal = AbortSignal.any([
    AbortSignal.timeout(timeoutMs),
    controller.signal,
  ]);
  return {
    signal,
    cleanup: () => {
      if (timer) clearInterval(timer);
    },
    wasStopped: () => stopped,
  };
}

export async function createLlamaProvider(args: {
  modelId: string;
  modelPath: string;
  extraModelPaths?: readonly string[];
  modelFileHash?: string;
  hashCachePath?: string;
  expectedSha256?: string;
  requireCachedHash?: boolean;
  baseUrl?: string;
  modelSettings?: ModelSettings;
  stopFile?: string;
  stopPollMs?: number;
}): Promise<ModelProvider> {
  const baseUrl = args.baseUrl ?? "http://127.0.0.1:8080";
  const modelSettings = args.modelSettings ?? DEFAULT_MODEL_SETTINGS;
  const resolveHash = async (p: string, expected?: string) =>
    args.hashCachePath
      ? await getOrComputeModelHash({
          modelPath: p,
          cachePath: args.hashCachePath,
          ...(expected ? { expectedSha256: expected } : {}),
          ...(args.requireCachedHash ? { requireCached: true } : {}),
        })
      : await (async () => {
          if (args.requireCachedHash) {
            throw new Error(
              `requireCachedHash=true requires hashCachePath for ${p}`,
            );
          }
          return sha256File(p);
        })();

  const modelFileHash =
    args.modelFileHash ??
    (await resolveHash(args.modelPath, args.expectedSha256));
  if (
    args.expectedSha256 &&
    modelFileHash.toLowerCase() !== args.expectedSha256.toLowerCase()
  ) {
    throw new Error(
      `Model SHA-256 mismatch for ${args.modelPath}: got ${modelFileHash}, expected ${args.expectedSha256}`,
    );
  }
  const modelFileHashes: { path: string; sha256: string }[] = [
    { path: args.modelPath, sha256: modelFileHash },
  ];
  for (const extraPath of args.extraModelPaths ?? []) {
    modelFileHashes.push({
      path: extraPath,
      sha256: await resolveHash(extraPath),
    });
  }

  return {
    id: args.modelId,
    modelFileHash,
    modelFileHashes,
    modelSettings,
    async checkHealth() {
      try {
        const res = await fetch(`${baseUrl}/health`, {
          signal: AbortSignal.timeout(3000),
        });
        return res.ok;
      } catch {
        return false;
      }
    },
    async complete({
      prompt,
      seed,
      jsonSchema,
      imagePaths,
      timeoutMs = 180_000,
    }) {
      const contentParts: (
        | { type: "image_url"; image_url: { url: string } }
        | { type: "text"; text: string }
      )[] = [];
      for (const imgPath of imagePaths ?? []) {
        contentParts.push({
          type: "image_url",
          image_url: { url: await toImageDataUrl(imgPath) },
        });
      }
      contentParts.push({ type: "text", text: prompt });

      if (isStopRequested(args.stopFile)) {
        throw new CardStopError(args.stopFile ?? DEFAULT_STOP_FILE);
      }
      const stopWatch = createStopAbortSignal(
        args.stopFile,
        timeoutMs,
        args.stopPollMs,
      );
      let res: Response;
      try {
        res = await fetch(`${baseUrl}/v1/chat/completions`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: stopWatch.signal,
          body: JSON.stringify({
            model: args.modelId,
            seed,
            temperature: modelSettings.temperature,
            max_tokens: modelSettings.maxTokens,
            chat_template_kwargs: { enable_thinking: modelSettings.thinking },
            messages: [{ role: "user", content: contentParts }],
            response_format: {
              type: "json_schema",
              json_schema: { name: "answer", strict: true, schema: jsonSchema },
            },
          }),
        });
      } catch (err) {
        if (stopWatch.wasStopped()) {
          throw new CardStopError(args.stopFile ?? DEFAULT_STOP_FILE);
        }
        throw err;
      } finally {
        stopWatch.cleanup();
      }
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
  budgetStartMs?: number;
  maxTasks?: number;
  requestTimeoutMs?: number;
  coldStartBeginMs?: number;
  now?: () => number;
  ways?: readonly GenerationWay[];
  only?: readonly ("generate" | "change" | "joints" | "pair-diff")[];
  stopFile?: string;
};

export type RunSummary = {
  freezeHash: string;
  completedNow: number;
  totalCompleted: number;
  stoppedByBudget: boolean;
  loopMismatches: { direct: number; moves: number };
  records: CaseRecord[];
};

const ModelSettingsSchema = z.object({
  temperature: z.number(),
  maxTokens: z.number(),
  ctxSize: z.number(),
  thinking: z.boolean(),
  gpuLayers: z.union([z.number(), z.literal("all")]),
  parallel: z.number().optional(),
  imageMinTokens: z.number().optional(),
  cpuMoe: z.boolean().optional(),
  nCpuMoe: z.number().optional(),
  extraArgs: z.array(z.string()).optional(),
  serverArgs: z.array(z.string()).optional(),
});

const CaseRecordSchema = z.object({
  freezeHash: z.string(),
  taskId: z.string(),
  taskKind: z.enum(["generate", "change", "joints", "pair-diff"]),
  modelId: z.string(),
  modelFileHash: z.string(),
  modelFileHashes: z
    .array(z.object({ path: z.string(), sha256: z.string() }))
    .optional(),
  modelSettings: ModelSettingsSchema,
  way: z.enum(["direct", "moves"]).optional(),
  caseId: z.string().optional(),
  versionIndex: z.number().optional(),
  batchSize: z.number().optional(),
  seed: z.number(),
  timestamp: z.string(),
  prompt: z.string(),
  imageHashes: z
    .array(z.object({ path: z.string(), sha256: z.string() }))
    .optional(),
  rawResponse: z.string(),
  repairedResponse: z.string().optional(),
  repairCount: z.number(),
  rawOutOfRange: z.array(z.string()).optional(),
  still: z.boolean().optional(),
  restMaxFloor: z.number().optional(),
  convertedJoints: z
    .array(z.object({ name: z.string(), x: z.number(), y: z.number() }))
    .optional(),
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
  const freezeHash = computeFreezeHash(options.provider.modelSettings);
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
      ? (options.budgetStartMs ?? now()) + options.budgetMinutes * 60_000
      : Infinity;

  const priorSummariesByCaseWay = new Map<
    string,
    { v: number; line: string }[]
  >();
  const recordPriorSummary = (
    way: GenerationWay,
    caseId: string,
    v: number,
    line: string,
  ) => {
    const key = `${way}:${caseId}`;
    const list = priorSummariesByCaseWay.get(key) ?? [];
    if (!list.some((item) => item.v === v)) {
      list.push({ v, line });
      list.sort((a, b) => a.v - b.v);
      priorSummariesByCaseWay.set(key, list);
    }
  };
  const caseById = new Map(FIXED_CASES.map((c) => [c.id, c]));
  for (const r of existing) {
    if (
      r.taskKind !== "generate" ||
      !r.valid ||
      !r.way ||
      !r.caseId ||
      r.versionIndex === undefined
    ) {
      continue;
    }
    if (r.way === "direct") {
      const fc = caseById.get(r.caseId);
      if (!fc) continue;
      const subject = getSubject(fc.subjectId);
      const val = validateAndRepairClip(
        r.repairedResponse ?? r.rawResponse,
        subject.rig,
        `${r.caseId}-v${r.versionIndex}`,
        `${r.caseId}-v${r.versionIndex}`,
        "direct",
      );
      if (val.valid && val.clip?.kind === "movement") {
        recordPriorSummary(
          "direct",
          r.caseId,
          r.versionIndex,
          `v${r.versionIndex + 1}: ${summarizeDirectClipForPrompt(val.clip)}`,
        );
      }
    } else {
      const compact = extractCompactJson(r.rawResponse);
      if (compact) {
        recordPriorSummary(
          "moves",
          r.caseId,
          r.versionIndex,
          `v${r.versionIndex + 1}: ${compact}`,
        );
      }
    }
  }

  type QueuedTask = {
    taskId: string;
    taskKind: CaseRecord["taskKind"];
    way?: GenerationWay;
    caseId?: string;
    versionIndex?: number;
    seed: number;
    prompt: string;
    buildPrompt?: () => string;
    imagePaths?: readonly string[];
    jsonSchema: Record<string, unknown>;
    runVerify: (raw: string) => {
      valid: boolean;
      repairCount: number;
      rawOutOfRange?: readonly string[];
      still?: boolean;
      restMaxFloor?: number;
      convertedJoints?: readonly { name: string; x: number; y: number }[];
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
          const buildPrompt = () => {
            const priors = (priorSummariesByCaseWay.get(`${way}:${c.id}`) ?? [])
              .filter((p) => p.v < v)
              .map((p) => p.line);
            return way === "direct"
              ? buildDirectGenerationPrompt(subject, c.request, v, priors)
              : buildMoveSelectionPrompt(subject, c.request, v, priors);
          };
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
            prompt: "",
            buildPrompt,
            jsonSchema,
            runVerify: (raw) => {
              const res = validateAndRepairClip(
                raw,
                subject.rig,
                `${c.id}-v${v}`,
                `${c.id}-v${v}`,
                way,
              );
              const motionCheck =
                res.valid && res.clip?.kind === "movement"
                  ? measureClipMotionFromRest(
                      subject.rig,
                      res.clip,
                      subjectTextures(subject),
                    )
                  : undefined;
              return {
                valid: res.valid,
                repairCount: res.repairCount,
                ...(res.rawOutOfRange
                  ? { rawOutOfRange: res.rawOutOfRange }
                  : {}),
                ...(motionCheck
                  ? {
                      still: motionCheck.still,
                      restMaxFloor: motionCheck.maxFloor,
                    }
                  : {}),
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
                const convertedJoints = scaleJointsFrom1000ToPixels(
                  parsed.joints,
                  768,
                  768,
                );
                const res = scoreJoints(
                  subj.markedJoints,
                  convertedJoints,
                  subj.baselineJoints,
                  subj.bbox,
                );
                return {
                  valid: Number.isFinite(res.modelMeanNorm),
                  repairCount: 0,
                  convertedJoints,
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
                return { valid: Array.isArray(parsed.changes), repairCount: 0 };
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
    const batchStartIdx = newRecords.length;
    let ranInBatch = 0;

    for (const task of batch.tasks) {
      if (isStopRequested(options.stopFile)) {
        throw new CardStopError(options.stopFile ?? DEFAULT_STOP_FILE);
      }
      if (options.maxTasks !== undefined && completedNow >= options.maxTasks) {
        stoppedByBudget = true;
        break;
      }

      const imageHashes = task.imagePaths
        ? await Promise.all(
            task.imagePaths.map(async (p) => ({
              path: relative(REPO_ROOT, p).replace(/\\/g, "/"),
              sha256: await sha256File(p),
            })),
          )
        : undefined;

      const t0 = now();
      let rawResponse = "";
      let valid = false;
      let repairCount = 0;
      let rawOutOfRange: readonly string[] | undefined;
      let still: boolean | undefined;
      let restMaxFloor: number | undefined;
      let convertedJoints:
        readonly { name: string; x: number; y: number }[] | undefined;
      let repairedResponse: string | undefined;
      let error: string | undefined;
      let parsedClip: Clip | undefined;

      const taskPrompt = task.buildPrompt ? task.buildPrompt() : task.prompt;
      try {
        const res = await options.provider.complete({
          prompt: taskPrompt,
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
          rawOutOfRange = verification.rawOutOfRange;
          still = verification.still;
          restMaxFloor = verification.restMaxFloor;
          convertedJoints = verification.convertedJoints;
          repairedResponse = verification.repairedResponse;
          error = verification.error;
          parsedClip = verification.parsedClip;
          if (
            valid &&
            task.taskKind === "generate" &&
            task.way &&
            task.caseId &&
            task.versionIndex !== undefined &&
            parsedClip?.kind === "movement"
          ) {
            if (task.way === "direct") {
              recordPriorSummary(
                "direct",
                task.caseId,
                task.versionIndex,
                `v${task.versionIndex + 1}: ${summarizeDirectClipForPrompt(parsedClip)}`,
              );
            } else {
              const compact = extractCompactJson(rawResponse);
              if (compact) {
                recordPriorSummary(
                  "moves",
                  task.caseId,
                  task.versionIndex,
                  `v${task.versionIndex + 1}: ${compact}`,
                );
              }
            }
          }
        }
      } catch (err) {
        if (err instanceof CardStopError) {
          throw err;
        }
        const msg =
          err instanceof Error ? err.message : "Provider request failed";
        if (options.provider.checkHealth) {
          const healthy = await options.provider
            .checkHealth()
            .catch(() => false);
          if (!healthy) {
            throw new Error(
              `Provider server is unreachable after task ${task.taskId} failed: ${msg}`,
              { cause: err },
            );
          }
        }
        error = msg;
      }

      const elapsedMs = now() - t0;
      ranInBatch++;
      const isCompleteBatchOfFour =
        batch.isGenerateBatch && batch.tasks.length === 4 && ranInBatch === 4;
      const batchEndMs = now();
      const batchWarmMs = isCompleteBatchOfFour
        ? batchEndMs - batchStartMs
        : undefined;
      const batchColdMs =
        isCompleteBatchOfFour &&
        !coldClockConsumed &&
        options.coldStartBeginMs !== undefined
          ? batchEndMs - options.coldStartBeginMs
          : undefined;
      if (batchColdMs !== undefined) coldClockConsumed = true;

      const record: CaseRecord = {
        freezeHash,
        taskId: task.taskId,
        taskKind: task.taskKind,
        modelId: options.provider.id,
        modelFileHash: options.provider.modelFileHash,
        ...(options.provider.modelFileHashes
          ? { modelFileHashes: options.provider.modelFileHashes }
          : {}),
        modelSettings: options.provider.modelSettings,
        ...(task.way ? { way: task.way } : {}),
        ...(task.caseId ? { caseId: task.caseId } : {}),
        ...(task.versionIndex !== undefined
          ? { versionIndex: task.versionIndex }
          : {}),
        ...(batch.isGenerateBatch ? { batchSize: batch.tasks.length } : {}),
        seed: task.seed,
        timestamp: new Date(now()).toISOString(),
        prompt: taskPrompt,
        ...(imageHashes ? { imageHashes } : {}),
        rawResponse,
        ...(repairedResponse ? { repairedResponse } : {}),
        repairCount,
        ...(rawOutOfRange ? { rawOutOfRange } : {}),
        ...(still !== undefined ? { still } : {}),
        ...(restMaxFloor !== undefined ? { restMaxFloor } : {}),
        ...(convertedJoints ? { convertedJoints } : {}),
        elapsedMs,
        ...(batchWarmMs !== undefined ? { batchWarmMs } : {}),
        ...(batchColdMs !== undefined ? { batchColdMs } : {}),
        valid,
        ...(error ? { error } : {}),
        ...(parsedClip ? { parsedClip } : {}),
      };
      // Write finished version immediately so a crash never loses it.
      appendFileSync(logPath, JSON.stringify(record) + "\n", "utf8");
      newRecords.push(record);
      completedNow++;
    }

    // Backfill batchWarmMs / batchColdMs onto in-memory summary for complete 4-version batches.
    if (batch.isGenerateBatch && batch.tasks.length === 4 && ranInBatch === 4) {
      const last = newRecords[newRecords.length - 1];
      if (last?.batchWarmMs !== undefined) {
        for (let i = batchStartIdx; i < newRecords.length - 1; i++) {
          newRecords[i] = {
            ...newRecords[i]!,
            batchWarmMs: last.batchWarmMs,
            ...(last.batchColdMs !== undefined
              ? { batchColdMs: last.batchColdMs }
              : {}),
          };
        }
      }
    }

    if (stoppedByBudget) break;
  }

  const allRecords = [...existing, ...newRecords];
  writeBlindPairStatementsFile(options.stateDir, allRecords);

  const loopMismatches = { direct: 0, moves: 0 };
  for (const r of allRecords) {
    if (r.taskKind !== "generate" || !r.valid || !r.way || !r.caseId) {
      continue;
    }
    const fc = caseById.get(r.caseId);
    if (!fc) continue;
    const subject = getSubject(fc.subjectId);
    const clipId = `${r.caseId}-v${r.versionIndex ?? 0}`;
    const val = validateAndRepairClip(
      r.repairedResponse ?? r.rawResponse,
      subject.rig,
      clipId,
      clipId,
      r.way,
    );
    if (val.valid && val.clip?.kind === "movement") {
      if (Boolean(val.clip.loop) !== requestWantsLoop(fc.request)) {
        loopMismatches[r.way]++;
      }
    }
  }

  return {
    freezeHash,
    completedNow,
    totalCompleted: existing.length + completedNow,
    stoppedByBudget,
    loopMismatches,
    records: allRecords,
  };
}

export type BlindPairEntry = {
  pairId: string;
  subjectName: string;
  beforeImage: string;
  afterImage: string;
  modelId: string;
  statements: string[];
};

export function writeBlindPairStatementsFile(
  stateDir: string,
  records: readonly CaseRecord[],
): string | null {
  const pairRecords = records.filter((r) => r.taskKind === "pair-diff");
  if (pairRecords.length === 0) return null;

  const pairById = new Map(PICTURE_PAIRS.map((p) => [p.id, p]));
  const entries: BlindPairEntry[] = [];
  for (const rec of pairRecords) {
    const pairId = rec.taskId.split(":").pop() ?? rec.taskId;
    const pair = pairById.get(pairId);
    if (!pair) continue;
    let statements: string[];
    try {
      const parsed = z
        .object({ changes: z.array(z.string()) })
        .parse(JSON.parse(rec.rawResponse));
      statements = parsed.changes;
    } catch {
      statements = rec.rawResponse ? [rec.rawResponse] : [];
    }
    entries.push({
      pairId: pair.id,
      subjectName: pair.subjectName,
      beforeImage: `docs/plans/evidence/animatica-foundation/motion-trial/${pair.beforeRelPath}`,
      afterImage: `docs/plans/evidence/animatica-foundation/motion-trial/${pair.afterRelPath}`,
      modelId: rec.modelId,
      statements,
    });
  }

  const outPath = join(stateDir, "pair-statements-blind.json");
  writeFileSync(outPath, JSON.stringify({ pairs: entries }, null, 2), "utf8");
  return outPath;
}

async function queueAndWaitComfyJob(
  comfyUrl: string,
  checkpoint: string,
  timeoutMs = 300_000,
): Promise<string> {
  const workflow = {
    "1": {
      class_type: "CheckpointLoaderSimple",
      inputs: { ckpt_name: checkpoint },
    },
    "2": {
      class_type: "CLIPTextEncode",
      inputs: { text: "simple lantern", clip: ["1", 1] },
    },
    "3": {
      class_type: "CLIPTextEncode",
      inputs: { text: "blurry", clip: ["1", 1] },
    },
    "4": {
      class_type: "EmptyLatentImage",
      inputs: { width: 256, height: 256, batch_size: 1 },
    },
    "5": {
      class_type: "KSampler",
      inputs: {
        seed: 42,
        steps: 4,
        cfg: 1,
        sampler_name: "euler",
        scheduler: "normal",
        denoise: 1,
        model: ["1", 0],
        positive: ["2", 0],
        negative: ["3", 0],
        latent_image: ["4", 0],
      },
    },
    "6": {
      class_type: "VAEDecode",
      inputs: { samples: ["5", 0], vae: ["1", 2] },
    },
    "7": {
      class_type: "PreviewImage",
      inputs: { images: ["6", 0] },
    },
  };
  const postRes = await fetch(`${comfyUrl}/prompt`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({ prompt: workflow }),
  });
  if (!postRes.ok) {
    throw new Error(`ComfyUI /prompt failed: HTTP ${postRes.status}`);
  }
  const { prompt_id: promptId } = z
    .object({ prompt_id: z.string() })
    .parse(await postRes.json());
  return await waitComfyPrompt(comfyUrl, promptId, timeoutMs);
}

async function postComfyJob(
  comfyUrl: string,
  checkpoint: string,
): Promise<string> {
  const workflow = {
    "1": {
      class_type: "CheckpointLoaderSimple",
      inputs: { ckpt_name: checkpoint },
    },
    "2": {
      class_type: "CLIPTextEncode",
      inputs: { text: "stand-in handover probe", clip: ["1", 1] },
    },
    "3": {
      class_type: "CLIPTextEncode",
      inputs: { text: "", clip: ["1", 1] },
    },
    "4": {
      class_type: "EmptyLatentImage",
      inputs: { width: 256, height: 256, batch_size: 1 },
    },
    "5": {
      class_type: "KSampler",
      inputs: {
        seed: 42,
        steps: 4,
        cfg: 1,
        sampler_name: "euler",
        scheduler: "simple",
        denoise: 1,
        model: ["1", 0],
        positive: ["2", 0],
        negative: ["3", 0],
        latent_image: ["4", 0],
      },
    },
    "6": {
      class_type: "VAEDecode",
      inputs: { samples: ["5", 0], vae: ["1", 2] },
    },
    "7": {
      class_type: "PreviewImage",
      inputs: { images: ["6", 0] },
    },
  };
  const postRes = await fetch(`${comfyUrl}/prompt`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({ prompt: workflow }),
  });
  if (!postRes.ok) {
    throw new Error(`ComfyUI /prompt failed: HTTP ${postRes.status}`);
  }
  const { prompt_id: promptId } = z
    .object({ prompt_id: z.string() })
    .parse(await postRes.json());
  return promptId;
}

async function waitComfyPrompt(
  comfyUrl: string,
  promptId: string,
  timeoutMs = 120_000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const histRes = await fetch(`${comfyUrl}/history/${promptId}`, {
      signal: AbortSignal.timeout(5000),
    });
    if (histRes.ok) {
      const hist = z
        .record(
          z.string(),
          z
            .object({
              status: z
                .object({
                  completed: z.boolean().optional(),
                  status_str: z.string().optional(),
                  messages: z.array(z.unknown()).optional(),
                })
                .optional(),
            })
            .passthrough(),
        )
        .parse(await histRes.json());
      const entry = hist[promptId];
      if (entry) {
        if (entry.status?.status_str === "error") {
          throw new Error(
            `ComfyUI job ${promptId} failed: ${JSON.stringify(entry.status.messages ?? [])}`,
          );
        }
        if (entry.status?.completed !== false) {
          return promptId;
        }
      }
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(
    `ComfyUI job ${promptId} did not finish within ${timeoutMs} ms`,
  );
}

function defaultQueryGpuMemoryUsedMb(): Promise<number | null> {
  try {
    const out = execSync(
      "nvidia-smi --query-gpu=memory.used --format=csv,noheader,nounits",
      { encoding: "utf8", timeout: 5000 },
    ).trim();
    const n = Number(out.split(/\r?\n/)[0]?.trim());
    return Promise.resolve(Number.isFinite(n) ? n : null);
  } catch {
    return Promise.resolve(null);
  }
}

export type ColdBenchmarkResult = {
  checkpoint: string;
  vramWaitMs: number;
  llamaColdMs: number;
  comfyColdMs: number;
  batchRecords: CaseRecord[];
};

export async function runColdBenchmark(args: {
  comfyUrl: string;
  comfyCheckpoint?: string;
  llamaBaseUrl: string;
  modelId: string;
  modelPath: string;
  extraModelPaths?: readonly string[];
  expectedSha256?: string;
  hashCachePath?: string;
  requireCachedHash?: boolean;
  modelSettings: ModelSettings;
  stateDir: string;
  way?: GenerationWay;
  stopFile?: string;
  startLlamaServer: () => Promise<void>;
  stopLlamaServer: () => Promise<void>;
  queryGpuMemoryUsedMb?: () => Promise<number | null>;
  requestTimeoutMs?: number;
  warmupOnly?: boolean;
  now?: () => number;
}): Promise<ColdBenchmarkResult> {
  const now = args.now ?? Date.now;
  const way = args.way ?? "direct";
  const stopFile = args.stopFile ?? DEFAULT_STOP_FILE;
  const queryMem = args.queryGpuMemoryUsedMb ?? defaultQueryGpuMemoryUsedMb;
  if (
    existsSync(join(args.stateDir, "results.jsonl")) ||
    existsSync(join(args.stateDir, "cold-benchmark.json"))
  ) {
    throw new Error(
      `Cold benchmark folder already has answers: ${args.stateDir}`,
    );
  }
  mkdirSync(args.stateDir, { recursive: true });
  const vramLogPath = join(args.stateDir, "nvidia-smi-vram.jsonl");
  writeFileSync(vramLogPath, "", "utf8");
  const sampleVramOnce = async () => {
    const usedMb = await queryMem();
    appendFileSync(
      vramLogPath,
      JSON.stringify({
        timestamp: new Date(now()).toISOString(),
        vramUsedMb: usedMb,
      }) + "\n",
      "utf8",
    );
  };
  await sampleVramOnce();
  const vramTimer = setInterval(() => {
    void sampleVramOnce();
  }, 1000);

  try {
    const freeComfyStrict = async () => {
      const freeRes = await fetch(`${args.comfyUrl}/free`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(15_000),
        body: JSON.stringify({ unload_models: true, free_memory: true }),
      });
      if (!freeRes.ok) {
        throw new Error(`ComfyUI /free failed: HTTP ${freeRes.status}`);
      }
      const vramDeadline = Date.now() + 60_000;
      const vramStart = now();
      let freed = false;
      while (Date.now() < vramDeadline) {
        const usedMb = await queryMem();
        if (usedMb !== null && usedMb < 3500) {
          freed = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 500));
      }
      const waitMs = now() - vramStart;
      if (!freed) {
        throw new Error(
          `GPU memory did not drop below 3500 MiB within 60 s after ComfyUI /free`,
        );
      }
      return waitMs;
    };

    // a) Check ComfyUI queue is empty and warm ComfyUI with one small picture job (flux1-dev-fp8.safetensors, 300 s first load).
    if (isStopRequested(stopFile)) throw new CardStopError(stopFile);
    const qRes = await fetch(`${args.comfyUrl}/queue`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!qRes.ok) {
      throw new Error(`ComfyUI /queue check failed: HTTP ${qRes.status}`);
    }
    const q = z
      .object({
        queue_running: z.array(z.unknown()),
        queue_pending: z.array(z.unknown()),
      })
      .parse(await qRes.json());
    if (q.queue_running.length > 0 || q.queue_pending.length > 0) {
      throw new Error("ComfyUI queue is not empty; refusing cold benchmark.");
    }

    const checkpoint = args.comfyCheckpoint ?? "flux1-dev-fp8.safetensors";
    if (isStopRequested(stopFile)) throw new CardStopError(stopFile);
    try {
      await queueAndWaitComfyJob(args.comfyUrl, checkpoint, 300_000);
    } catch (err) {
      try {
        await freeComfyStrict();
      } catch (cleanErr) {
        const jobMsg = err instanceof Error ? err.message : String(err);
        const cleanMsg =
          cleanErr instanceof Error ? cleanErr.message : String(cleanErr);
        throw new Error(`${jobMsg}; cleanup also failed: ${cleanMsg}`, {
          cause: cleanErr,
        });
      }
      throw err;
    }

    // b) Start the clock when the ComfyUI job finishes.
    const t1 = now();
    let vramWaitMs: number;
    let llamaColdMs: number;
    let batchRecords: CaseRecord[];
    try {
      // c) POST /free, wait until nvidia-smi shows < 3,500 MiB (max 60 s), start llama-server, run batch of 4.
      vramWaitMs = await freeComfyStrict();

      if (isStopRequested(stopFile)) throw new CardStopError(stopFile);
      await args.startLlamaServer();
      const provider = await createLlamaProvider({
        modelId: args.modelId,
        modelPath: args.modelPath,
        ...(args.extraModelPaths
          ? { extraModelPaths: args.extraModelPaths }
          : {}),
        ...(args.hashCachePath ? { hashCachePath: args.hashCachePath } : {}),
        ...(args.expectedSha256 ? { expectedSha256: args.expectedSha256 } : {}),
        ...(args.requireCachedHash !== undefined
          ? { requireCachedHash: args.requireCachedHash }
          : {}),
        baseUrl: args.llamaBaseUrl,
        modelSettings: args.modelSettings,
        stopFile,
      });
      if (args.warmupOnly) {
        batchRecords = [];
        for (let v = 0; v < 4; v++) {
          const t0 = now();
          const res = await provider.complete({
            prompt: `Warm-up motion clip version ${v + 1} for a drawn mascot waving its tail gently. Bones: body, head, arm, tail. Return valid JSON.`,
            seed: 9000 + v,
            jsonSchema: directMovementJsonSchema([
              "body",
              "head",
              "arm",
              "tail",
            ]),
            ...(args.requestTimeoutMs !== undefined
              ? { timeoutMs: args.requestTimeoutMs }
              : {}),
          });
          const elapsedMs = now() - t0;
          batchRecords.push({
            freezeHash: "warmup",
            taskId: `warmup:${args.modelId}:cold:v${v}`,
            taskKind: "generate",
            modelId: args.modelId,
            modelFileHash: provider.modelFileHash,
            modelSettings: args.modelSettings,
            way: "direct",
            caseId: "warmup-mascot",
            versionIndex: v,
            batchSize: 4,
            seed: 9000 + v,
            timestamp: new Date(now()).toISOString(),
            prompt: "warmup-mascot",
            rawResponse: res.content,
            repairCount: 0,
            elapsedMs,
            valid: res.content.length > 0 && res.finishReason !== "length",
          });
        }
      } else {
        const summary = await runTrial({
          provider,
          stateDir: args.stateDir,
          only: ["generate"],
          ways: [way],
          maxTasks: 4,
          coldStartBeginMs: t1,
          stopFile,
          ...(args.requestTimeoutMs !== undefined
            ? { requestTimeoutMs: args.requestTimeoutMs }
            : {}),
          now,
        });
        batchRecords = summary.records;
      }
      // d) Stop the clock after the batch of 4 finishes.
      llamaColdMs = now() - t1;
    } finally {
      await args.stopLlamaServer();
    }

    // Other way: stop llama-server, start clock, queue the same small picture job, stop when done, then free ComfyUI.
    if (isStopRequested(stopFile)) throw new CardStopError(stopFile);
    const t2 = now();
    let comfyColdMs = 0;
    let lastJobErr: Error | null = null;
    try {
      await queueAndWaitComfyJob(args.comfyUrl, checkpoint);
      comfyColdMs = now() - t2;
    } catch (err) {
      lastJobErr = err instanceof Error ? err : new Error(String(err));
    }
    try {
      await freeComfyStrict();
    } catch (cleanErr) {
      if (lastJobErr !== null) {
        const cleanMsg =
          cleanErr instanceof Error ? cleanErr.message : String(cleanErr);
        throw new Error(
          `${lastJobErr.message}; cleanup also failed: ${cleanMsg}`,
          {
            cause: cleanErr,
          },
        );
      }
      throw cleanErr;
    }
    if (lastJobErr !== null) {
      throw lastJobErr;
    }

    const result: ColdBenchmarkResult = {
      checkpoint,
      vramWaitMs,
      llamaColdMs,
      comfyColdMs,
      batchRecords,
    };
    writeFileSync(
      join(args.stateDir, "cold-benchmark.json"),
      JSON.stringify(
        {
          checkpoint,
          way,
          vramWaitMs,
          llamaColdMs,
          comfyColdMs,
          modelId: args.modelId,
          modelSettings: args.modelSettings,
        },
        null,
        2,
      ),
      "utf8",
    );
    return result;
  } finally {
    clearInterval(vramTimer);
    await sampleVramOnce();
  }
}

export type HandoverBenchmarkResult = {
  checkpoint: string;
  baselineJobMs: number;
  baselinePeakVramMb: number | null;
  caseAWaitMs: number;
  caseAPeakVramMb: number | null;
  caseBJobMs: number;
  caseBPassed: boolean;
  caseBError: string | null;
  caseBIdleLlamaVramMb: number | null;
  caseBPeakVramMb: number | null;
};

export async function runHandoverBenchmark(args: {
  comfyUrl: string;
  comfyCheckpoint?: string;
  stateDir: string;
  stopFile?: string;
  startLlamaServer: () => Promise<void>;
  stopLlamaServer: () => Promise<void>;
  queryGpuMemoryUsedMb?: () => Promise<number | null>;
  now?: () => number;
}): Promise<HandoverBenchmarkResult> {
  const now = args.now ?? Date.now;
  const stopFile = args.stopFile ?? DEFAULT_STOP_FILE;
  const queryMem = args.queryGpuMemoryUsedMb ?? defaultQueryGpuMemoryUsedMb;
  const checkpoint = args.comfyCheckpoint ?? "flux1-dev-fp8.safetensors";
  mkdirSync(args.stateDir, { recursive: true });
  const vramLogPath = join(args.stateDir, "nvidia-smi-vram.jsonl");
  writeFileSync(vramLogPath, "", "utf8");

  let stepPeakVram: number | null = null;
  const sampleVram = async (): Promise<number | null> => {
    const usedMb = await queryMem();
    if (usedMb !== null) {
      stepPeakVram =
        stepPeakVram === null ? usedMb : Math.max(stepPeakVram, usedMb);
    }
    appendFileSync(
      vramLogPath,
      JSON.stringify({
        timestamp: new Date(now()).toISOString(),
        vramUsedMb: usedMb,
      }) + "\n",
      "utf8",
    );
    return usedMb;
  };
  const vramTimer = setInterval(() => {
    void sampleVram();
  }, 1000);

  const freeComfy = async () => {
    const freeRes = await fetch(`${args.comfyUrl}/free`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({ unload_models: true, free_memory: true }),
    });
    if (!freeRes.ok) {
      throw new Error(`ComfyUI /free failed: HTTP ${freeRes.status}`);
    }
    const deadline = Date.now() + 60_000;
    let freed = false;
    while (Date.now() < deadline) {
      const m = await queryMem();
      if (m !== null && m < 3500) {
        freed = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    if (!freed) {
      throw new Error(
        "GPU memory did not drop below 3500 MiB within 60 s after ComfyUI /free",
      );
    }
  };

  try {
    if (isStopRequested(stopFile)) throw new CardStopError(stopFile);
    // Ensure queue starts empty
    const qRes = await fetch(`${args.comfyUrl}/queue`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!qRes.ok) {
      throw new Error(`ComfyUI /queue check failed: HTTP ${qRes.status}`);
    }
    const q = z
      .object({
        queue_running: z.array(z.unknown()),
        queue_pending: z.array(z.unknown()),
      })
      .parse(await qRes.json());
    if (q.queue_running.length > 0 || q.queue_pending.length > 0) {
      throw new Error("ComfyUI queue is not empty; refusing handover test.");
    }

    // Baseline: single 256x256 ComfyUI job alone
    if (isStopRequested(stopFile)) throw new CardStopError(stopFile);
    stepPeakVram = await sampleVram();
    const tBase = now();
    try {
      if (isStopRequested(stopFile)) throw new CardStopError(stopFile);
      await queueAndWaitComfyJob(args.comfyUrl, checkpoint, 300_000);
    } finally {
      await freeComfy();
    }
    const baselineJobMs = now() - tBase;
    const baselinePeakVramMb = stepPeakVram;

    // Case (a): stand-in job is already in ComfyUI's queue when we want the card (same workflow + clock + checks job result)
    if (isStopRequested(stopFile)) throw new CardStopError(stopFile);
    stepPeakVram = await sampleVram();
    const tA = now();
    try {
      if (isStopRequested(stopFile)) throw new CardStopError(stopFile);
      const pidA = await postComfyJob(args.comfyUrl, checkpoint);
      await waitComfyPrompt(args.comfyUrl, pidA, 300_000);
    } finally {
      await freeComfy();
    }
    const caseAWaitMs = now() - tA;
    const caseAPeakVramMb = stepPeakVram;

    // Case (b): job arrives while 35B is loaded and idle
    if (isStopRequested(stopFile)) throw new CardStopError(stopFile);
    let caseBJobMs = 0;
    let caseBPassed = false;
    let caseBError: string | null = null;
    let caseBIdleLlamaVramMb: number | null = null;
    stepPeakVram = null;
    try {
      await args.startLlamaServer();
      caseBIdleLlamaVramMb = await sampleVram();
      if (isStopRequested(stopFile)) throw new CardStopError(stopFile);
      const tB = now();
      try {
        await queueAndWaitComfyJob(args.comfyUrl, checkpoint, 300_000);
        caseBPassed = true;
      } catch (err) {
        caseBError = err instanceof Error ? err.message : String(err);
      }
      caseBJobMs = now() - tB;
    } finally {
      await args.stopLlamaServer();
      await freeComfy();
    }
    const caseBPeakVramMb = stepPeakVram;

    const result: HandoverBenchmarkResult = {
      checkpoint,
      baselineJobMs,
      baselinePeakVramMb,
      caseAWaitMs,
      caseAPeakVramMb,
      caseBJobMs,
      caseBPassed,
      caseBError,
      caseBIdleLlamaVramMb,
      caseBPeakVramMb,
    };
    writeFileSync(
      join(args.stateDir, "handover-benchmark.json"),
      JSON.stringify(result, null, 2),
      "utf8",
    );
    return result;
  } finally {
    clearInterval(vramTimer);
    await sampleVram();
  }
}

type SmallGrayImage = {
  lum: Float64Array;
  alpha: Uint8Array;
};

async function loadSmallGrayImage(imgPath: string): Promise<SmallGrayImage> {
  const { data } = await sharp(readFileSync(imgPath))
    .ensureAlpha()
    .resize(32, 32, {
      fit: "contain",
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const n = 32 * 32;
  const lum = new Float64Array(n);
  const alpha = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    lum[i] =
      0.299 * (data[o] ?? 0) +
      0.587 * (data[o + 1] ?? 0) +
      0.114 * (data[o + 2] ?? 0);
    alpha[i] = data[o + 3] ?? 0;
  }
  return { lum, alpha };
}

function overlapCorrelation(a: SmallGrayImage, b: SmallGrayImage): number {
  let count = 0;
  let sumA = 0;
  let sumB = 0;
  for (let i = 0; i < a.lum.length; i++) {
    if ((a.alpha[i] ?? 0) > 20 && (b.alpha[i] ?? 0) > 20) {
      count++;
      sumA += a.lum[i] ?? 0;
      sumB += b.lum[i] ?? 0;
    }
  }
  if (count < 50) return 0;
  const meanA = sumA / count;
  const meanB = sumB / count;
  let num = 0;
  let denA = 0;
  let denB = 0;
  for (let i = 0; i < a.lum.length; i++) {
    if ((a.alpha[i] ?? 0) > 20 && (b.alpha[i] ?? 0) > 20) {
      const da = (a.lum[i] ?? 0) - meanA;
      const db = (b.lum[i] ?? 0) - meanB;
      num += da * db;
      denA += da * da;
      denB += db * db;
    }
  }
  const denom = Math.sqrt(denA * denB);
  return denom > 0 ? num / denom : 0;
}

export async function assertWarmupAssetsDistinctFromTestSet(args: {
  warmupDir: string;
  testDirs?: readonly string[];
  correlationThreshold?: number;
}): Promise<void> {
  const threshold = args.correlationThreshold ?? 0.85;
  const testDirs = args.testDirs ?? [
    join(EVIDENCE_DIR, "subjects"),
    join(EVIDENCE_DIR, "pairs"),
  ];
  const warmupFiles = readdirSync(args.warmupDir)
    .filter((f) => /\.(webp|png)$/i.test(f))
    .sort()
    .map((f) => join(args.warmupDir, f));
  const testFiles: string[] = [];
  for (const d of testDirs) {
    if (!existsSync(d)) continue;
    for (const f of readdirSync(d).sort()) {
      if (/\.(webp|png)$/i.test(f)) testFiles.push(join(d, f));
    }
  }

  const loadedTest = await Promise.all(
    testFiles.map(async (p) => ({ path: p, img: await loadSmallGrayImage(p) })),
  );
  for (const wp of warmupFiles) {
    const wImg = await loadSmallGrayImage(wp);
    for (const t of loadedTest) {
      const corr = overlapCorrelation(wImg, t.img);
      if (corr >= threshold) {
        throw new Error(
          `Warm-up picture ${wp} matches test picture ${t.path} (overlap gray correlation=${corr.toFixed(4)} >= ${threshold})`,
        );
      }
    }
  }
}

export type PreflightPiece = {
  name: string;
  modelFiles: readonly string[];
  stateDir: string;
  port?: number;
  requireCachedHashes?: boolean;
};

export type PreflightResult = {
  ok: boolean;
  errors: string[];
  checkedPieces: number;
};

async function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolvePort) => {
    const srv = createNetServer();
    srv.once("error", () => resolvePort(false));
    srv.listen(port, "127.0.0.1", () => {
      srv.close(() => resolvePort(true));
    });
  });
}

export async function runPreflightCheck(args: {
  pieces: readonly PreflightPiece[];
  llamaBin?: string;
  nvidiaSmiBin?: string;
  hashCachePath?: string;
}): Promise<PreflightResult> {
  const errors: string[] = [];

  if (args.llamaBin) {
    try {
      const fd = openSync(args.llamaBin, "r");
      closeSync(fd);
    } catch (err) {
      errors.push(
        `llama-server binary unreadable (${args.llamaBin}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  if (args.nvidiaSmiBin) {
    try {
      if (/\.(mjs|js)$/i.test(args.nvidiaSmiBin)) {
        execFileSync(process.execPath, [args.nvidiaSmiBin, "--version"], {
          encoding: "utf8",
          timeout: 5000,
        });
      } else {
        execFileSync(args.nvidiaSmiBin, ["--version"], {
          encoding: "utf8",
          timeout: 5000,
        });
      }
    } catch (err) {
      errors.push(
        `nvidia-smi check failed (${args.nvidiaSmiBin}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  let cache: Record<string, z.infer<typeof HashCacheEntrySchema>> = {};
  const needsAnyCache = args.pieces.some((p) => p.requireCachedHashes);
  if (needsAnyCache) {
    if (!args.hashCachePath || !existsSync(args.hashCachePath)) {
      errors.push(
        `Hash cache file missing: ${args.hashCachePath ?? "(not provided)"}`,
      );
    } else {
      try {
        cache = HashCacheSchema.parse(
          JSON.parse(readFileSync(args.hashCachePath, "utf8")),
        );
      } catch (err) {
        errors.push(
          `Hash cache unreadable/invalid (${args.hashCachePath}): ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  const checkedPorts = new Map<number, boolean>();
  for (const piece of args.pieces) {
    for (const file of piece.modelFiles) {
      try {
        const fd = openSync(file, "r");
        closeSync(fd);
        if (piece.requireCachedHashes && args.hashCachePath) {
          const st = statSync(file);
          const normKey = normalizeCachePath(file);
          const entry =
            cache[normKey] ??
            cache[file] ??
            Object.values(cache).find(
              (e) => normalizeCachePath(e.path) === normKey,
            );
          if (!entry) {
            errors.push(`[${piece.name}] Missing hash in cache for ${file}`);
          } else if (entry.size !== st.size || entry.mtimeMs !== st.mtimeMs) {
            errors.push(
              `[${piece.name}] Stale hash cache entry for ${file} (size/mtime mismatch)`,
            );
          }
        }
      } catch (err) {
        errors.push(
          `[${piece.name}] Cannot open file ${file}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    if (piece.port !== undefined) {
      let free = checkedPorts.get(piece.port);
      if (free === undefined) {
        free = await isPortFree(piece.port);
        checkedPorts.set(piece.port, free);
      }
      if (!free) {
        errors.push(`[${piece.name}] Port 127.0.0.1:${piece.port} is in use`);
      }
    }

    try {
      mkdirSync(piece.stateDir, { recursive: true });
      const probe = join(piece.stateDir, ".preflight-write-test");
      writeFileSync(probe, "ok", "utf8");
      rmSync(probe, { force: true });
    } catch (err) {
      errors.push(
        `[${piece.name}] Output folder not writable (${piece.stateDir}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    checkedPieces: args.pieces.length,
  };
}
