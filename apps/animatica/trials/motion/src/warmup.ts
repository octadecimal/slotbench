import { execSync, spawn, type ChildProcess } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import sharp from "sharp";
import { z } from "zod";
import { readMotion, type Movement } from "@slotbench/motion";
import {
  buildRig,
  placeJoints,
  type PixelPicture,
} from "@slotbench/motion/build";
import {
  buildChangePrompt,
  buildDirectGenerationPrompt,
  buildJointsPrompt,
  buildMoveSelectionPrompt,
  buildPairDiffPrompt,
  summarizeDirectClipForPrompt,
} from "./prompts.js";
import {
  measureClipDifference,
  measureClipMotionFromRest,
  type FrameBuffer,
} from "./rasterizer.js";
import {
  buildLlamaServerArgs,
  CardStopError,
  createStopAbortSignal,
  DEFAULT_STOP_FILE,
  getModelSettingsForModel,
  isStopRequested,
  verifyLlamaServerState,
} from "./runner.js";
import {
  directMovementJsonSchema,
  jointsJsonSchema,
  moveSelectionJsonSchema,
  pictureDiffJsonSchema,
} from "./schemas.js";
import {
  extractCompactJson,
  scaleJointsFrom1000ToPixels,
  scoreJoints,
  validateAndRepairClip,
} from "./scoring.js";
import type { ModelSettings, SubjectDef } from "./types.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const WARMUP_ASSETS_DIR = join(HERE, "..", "warmup-assets");

const { values } = parseArgs({
  options: {
    model: { type: "string", required: true },
    "model-path": { type: "string", required: true },
    "mmproj-path": { type: "string", default: "" },
    "base-url": { type: "string", default: "http://127.0.0.1:8080" },
    "llama-bin": {
      type: "string",
      default: "C:/code/animatica-models/llama-b13368/llama-server.exe",
    },
    "state-dir": { type: "string", required: true },
    "budget-minutes": { type: "string", default: "10" },
    "max-tasks": { type: "string" },
    "n-cpu-moe": { type: "string" },
    "only-generate": { type: "boolean", default: false },
    "no-start-server": { type: "boolean", default: false },
    "stop-file": { type: "string", default: DEFAULT_STOP_FILE },
    "stop-poll-ms": { type: "string", default: "2000" },
  },
});

const modelId = values.model ?? "";
const modelPath = values["model-path"] ?? "";
const mmprojPath = values["mmproj-path"];
const baseUrl = values["base-url"];
const stateDir = values["state-dir"] ?? "";
const budgetMinutes = Number(values["budget-minutes"]);
const stopFile = values["stop-file"];
const stopPollMs = Number(values["stop-poll-ms"]);
if (!modelId || !modelPath || !stateDir) {
  throw new Error("--model, --model-path, and --state-dir are required");
}

const baseSettings = getModelSettingsForModel(
  modelId,
  values["n-cpu-moe"] !== undefined
    ? { nCpuMoe: Number(values["n-cpu-moe"]) }
    : undefined,
);
const serverArgs = buildLlamaServerArgs({
  port: new URL(baseUrl).port || "8080",
  modelPath,
  ...(mmprojPath ? { mmprojPath } : {}),
  modelSettings: baseSettings,
});
const modelSettings: ModelSettings = { ...baseSettings, serverArgs };

let serverProc: ChildProcess | undefined;
let serverLog = "";

async function waitForReady(proc: ChildProcess, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (isStopRequested(stopFile)) {
      throw new CardStopError(stopFile);
    }
    if (proc.exitCode !== null) {
      throw new Error(`llama-server exited with code ${proc.exitCode}`);
    }
    try {
      const r = await fetch(`${baseUrl}/health`, {
        signal: AbortSignal.timeout(2000),
      });
      if (r.ok) return;
    } catch {
      // starting
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("llama-server timeout");
}

async function stopServer() {
  const proc = serverProc;
  if (!proc) return;
  serverProc = undefined;
  if (proc.exitCode !== null) return;
  await new Promise<void>((resolve) => {
    const t = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {
        // ignore
      }
      resolve();
    }, 5000);
    proc.once("exit", () => {
      clearTimeout(t);
      resolve();
    });
    try {
      proc.kill("SIGTERM");
    } catch {
      clearTimeout(t);
      resolve();
    }
  });
}

function queryGpuMemMb(): number | null {
  try {
    const out = execSync(
      "nvidia-smi --query-gpu=memory.used --format=csv,noheader,nounits",
      { encoding: "utf8", timeout: 5000 },
    ).trim();
    const n = Number(out.split(/\r?\n/)[0]?.trim());
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

async function callChat(args: {
  prompt: string;
  seed: number;
  temperature: number;
  maxTokens?: number;
  jsonSchema?: Record<string, unknown>;
  imagePaths?: string[];
}) {
  const contentParts: (
    | { type: "image_url"; image_url: { url: string } }
    | { type: "text"; text: string }
  )[] = [];
  for (const p of args.imagePaths ?? []) {
    const buf = await sharp(p).ensureAlpha().png().toBuffer();
    contentParts.push({
      type: "image_url",
      image_url: { url: `data:image/png;base64,${buf.toString("base64")}` },
    });
  }
  contentParts.push({ type: "text", text: args.prompt });

  if (isStopRequested(stopFile)) {
    throw new CardStopError(stopFile);
  }
  const stopWatch = createStopAbortSignal(stopFile, 180_000, stopPollMs);
  const t0 = Date.now();
  let res: Response;
  try {
    res = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: stopWatch.signal,
      body: JSON.stringify({
        model: modelId,
        seed: args.seed,
        temperature: args.temperature,
        max_tokens: args.maxTokens ?? modelSettings.maxTokens,
        chat_template_kwargs: { enable_thinking: modelSettings.thinking },
        messages: [{ role: "user", content: contentParts }],
        ...(args.jsonSchema
          ? {
              response_format: {
                type: "json_schema",
                json_schema: {
                  name: "answer",
                  strict: true,
                  schema: args.jsonSchema,
                },
              },
            }
          : {}),
      }),
    });
  } catch (err) {
    if (stopWatch.wasStopped()) {
      throw new CardStopError(stopFile);
    }
    throw err;
  } finally {
    stopWatch.cleanup();
  }
  const elapsedMs = Date.now() - t0;
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  }
  const RespSchema = z.object({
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
    timings: z
      .object({
        predicted_per_second: z.number().optional(),
        predicted_n: z.number().optional(),
      })
      .optional(),
    usage: z.object({ completion_tokens: z.number().optional() }).optional(),
  });
  const data = RespSchema.parse(await res.json());
  const first = data.choices?.[0];
  const content = first?.message?.content ?? "";
  const reasoningContent = first?.message?.reasoning_content ?? "";
  const finishReason = first?.finish_reason ?? "unknown";
  const tps =
    data.timings?.predicted_per_second ??
    (data.usage?.completion_tokens && elapsedMs > 0
      ? (data.usage.completion_tokens * 1000) / elapsedMs
      : null);
  return { content, reasoningContent, finishReason, elapsedMs, tps };
}

const WarmupRecordSchema = z.object({
  taskId: z.string(),
  prompt: z.string(),
  rawResponse: z.string(),
  finishReason: z.string(),
  elapsedMs: z.number(),
  tps: z.number().nullable(),
  error: z.string().nullable(),
  valid: z.boolean(),
  repairCount: z.number().optional(),
  rawOutOfRange: z.array(z.string()).optional(),
  still: z.boolean().optional(),
  restMaxFloor: z.number().optional(),
  convertedJoints: z
    .array(z.object({ name: z.string(), x: z.number(), y: z.number() }))
    .optional(),
});
type WarmupRecord = z.infer<typeof WarmupRecordSchema>;

mkdirSync(stateDir, { recursive: true });
const resultsLogPath = join(stateDir, "warmup-results.jsonl");
const existingRecords: WarmupRecord[] = existsSync(resultsLogPath)
  ? readFileSync(resultsLogPath, "utf8")
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0)
      .map((l) => WarmupRecordSchema.parse(JSON.parse(l)))
  : [];
const existingById = new Map(existingRecords.map((r) => [r.taskId, r]));

let completedNow = 0;
const maxTasks =
  values["max-tasks"] !== undefined ? Number(values["max-tasks"]) : Infinity;

function saveRecord(rec: WarmupRecord) {
  appendFileSync(resultsLogPath, JSON.stringify(rec) + "\n", "utf8");
  existingById.set(rec.taskId, rec);
  completedNow++;
}

const turnStartMs = Date.now();
const deadlineMs = turnStartMs + budgetMinutes * 60_000;

try {
  if (isStopRequested(stopFile)) {
    throw new CardStopError(stopFile);
  }
  if (!values["no-start-server"]) {
    const llamaBin = values["llama-bin"];
    const proc = /\.(mjs|js)$/i.test(llamaBin)
      ? spawn(process.execPath, [llamaBin, ...serverArgs], {
          stdio: ["ignore", "pipe", "pipe"],
        })
      : spawn(llamaBin, serverArgs, {
          stdio: ["ignore", "pipe", "pipe"],
        });
    serverProc = proc;
    proc.stdout?.on("data", (c: Buffer) => {
      serverLog += c.toString("utf8");
    });
    proc.stderr?.on("data", (c: Buffer) => {
      serverLog += c.toString("utf8");
    });
    await waitForReady(proc);
  }
  const loadMs = Date.now() - turnStartMs;
  writeFileSync(join(stateDir, "llama-server.log"), serverLog, "utf8");
  const verification = await verifyLlamaServerState({
    baseUrl,
    logText: serverLog,
    modelSettings,
  });
  const vramMb = queryGpuMemMb();

  // Point 3: verify thinking is actually off by asking one short question.
  const thinkingProbe = await callChat({
    prompt: "Reply with the single word: ready.",
    seed: 7999,
    temperature: 0,
    maxTokens: 32,
  });
  const thinkingCheck = {
    passed:
      thinkingProbe.content.trim().length > 0 &&
      thinkingProbe.reasoningContent.trim().length === 0 &&
      !/<think>/i.test(thinkingProbe.content) &&
      thinkingProbe.finishReason === "stop",
    content: thinkingProbe.content,
    reasoningContent: thinkingProbe.reasoningContent,
    finishReason: thinkingProbe.finishReason,
    offloadedLayers: verification.offloadedLayers,
  };
  if (!thinkingCheck.passed) {
    throw new Error(
      `Thinking-off check failed for ${modelId}: ${JSON.stringify(thinkingCheck)}`,
    );
  }

  // Point 1: warm-up drawn mascot subject (outside fixed set, from warmup-assets/mascot-before.webp).
  const mascotImgPath = join(WARMUP_ASSETS_DIR, "mascot-before.webp");
  const { data: mascotRaw, info: mascotInfo } = await sharp(mascotImgPath)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const mascotPx: PixelPicture = {
    width: mascotInfo.width,
    height: mascotInfo.height,
    data: new Uint8Array(mascotRaw),
  };
  const rigBuild = buildRig({
    variant: {
      id: "warmup-mascot-base",
      assetId: "warmup-mascot",
      sourceId: "warmup-mascot",
      crop: {
        source: { width: mascotPx.width, height: mascotPx.height },
        region: { x: 0, y: 0, width: mascotPx.width, height: mascotPx.height },
        output: { width: mascotPx.width, height: mascotPx.height },
      },
      pivot: { x: mascotPx.width / 2, y: mascotPx.height / 2 },
    },
    picture: mascotPx,
    target: { kind: "symbol", id: "warmup-mascot" },
    bones: [
      {
        id: "body",
        name: "Body",
        joint: { x: 384, y: 405 },
        tip: { x: 384, y: 278 },
      },
      {
        id: "head",
        name: "Head",
        parentId: "body",
        joint: { x: 384, y: 267 },
        tip: { x: 384, y: 112 },
      },
      {
        id: "arm",
        name: "Arm",
        parentId: "body",
        joint: { x: 477, y: 308 },
        tip: { x: 315, y: 375 },
      },
      {
        id: "tail",
        name: "Tail",
        parentId: "body",
        joint: { x: 472, y: 548 },
        tip: { x: 612, y: 450 },
      },
    ],
  });
  const rig = rigBuild.rig;
  const mascotSubj: SubjectDef = {
    id: "warmup-mascot",
    name: "Drawn Mascot",
    kind: "character",
    source: "drawn-in-code",
    sourceDetail: "warmup-outside-fixed-set",
    imageRelPath: "warmup-assets/mascot-before.webp",
    bbox: { x: 207, y: 57, width: 419, height: 611 },
    markedJoints: [
      {
        id: "body",
        name: "Body",
        description: "torso center",
        joint: { x: 384, y: 405 },
        tip: { x: 384, y: 278 },
      },
      {
        id: "head",
        name: "Head",
        description: "neck base of head",
        parentId: "body",
        joint: { x: 384, y: 267 },
        tip: { x: 384, y: 112 },
      },
      {
        id: "arm",
        name: "Arm",
        description: "shoulder of arm holding wand",
        parentId: "body",
        joint: { x: 477, y: 308 },
        tip: { x: 315, y: 375 },
      },
      {
        id: "tail",
        name: "Tail",
        description: "base of tail",
        parentId: "body",
        joint: { x: 472, y: 548 },
        tip: { x: 612, y: 450 },
      },
    ],
    rig,
  };
  const textures = new Map<string, FrameBuffer>(
    rig.parts.map((p) => [
      p.id,
      { width: mascotPx.width, height: mascotPx.height, data: mascotPx.data },
    ]),
  );
  const boneIds = rig.bones.map((b) => b.id);

  // Point 2: three distinct requests (loop, single move, part-specific)
  const motionRequests = [
    {
      id: "loop",
      text: "looping idle breathing and gentle tail sway",
    },
    {
      id: "single-move",
      text: "hop forward once with a crisp landing",
    },
    {
      id: "part-only",
      text: "wag the Tail briskly while keeping the Body steady",
    },
  ] as const;

  let stoppedByBudget = false;

  const runBatch = async (
    reqId: string,
    reqText: string,
    way: "direct" | "moves",
    temp: number,
  ) => {
    const clips: Movement[] = [];
    const tpsList: number[] = [];
    const priorLines: string[] = [];
    let validCount = 0;

    for (let v = 0; v < 4; v++) {
      const taskId = `warmup:${modelId}:${way}:t${temp}:${reqId}:v${v}`;
      const prompt =
        way === "direct"
          ? buildDirectGenerationPrompt(mascotSubj, reqText, v, priorLines)
          : buildMoveSelectionPrompt(mascotSubj, reqText, v, priorLines);

      const prev = existingById.get(taskId);
      let rawResponse = prev?.rawResponse ?? "";
      if (!prev) {
        if (Date.now() >= deadlineMs || completedNow >= maxTasks) {
          stoppedByBudget = true;
          break;
        }
        const schema =
          way === "direct"
            ? directMovementJsonSchema(boneIds)
            : moveSelectionJsonSchema(boneIds);
        try {
          const r = await callChat({
            prompt,
            seed: 8000 + v,
            temperature: temp,
            jsonSchema: schema,
          });
          rawResponse = r.content;
          if (r.tps !== null) tpsList.push(r.tps);
          const val = validateAndRepairClip(
            r.content,
            rig,
            `w-${reqId}-${v}`,
            `w-${reqId}-${v}`,
            way,
          );
          const valid =
            r.finishReason !== "length" &&
            val.valid &&
            val.clip?.kind === "movement";
          const motionCheck =
            valid && val.clip?.kind === "movement"
              ? measureClipMotionFromRest(rig, val.clip, textures)
              : undefined;
          saveRecord({
            taskId,
            prompt,
            rawResponse: r.content,
            finishReason: r.finishReason,
            elapsedMs: r.elapsedMs,
            tps: r.tps,
            error:
              r.finishReason === "length" ? "truncated" : (val.error ?? null),
            valid,
            repairCount: val.repairCount,
            ...(val.rawOutOfRange
              ? { rawOutOfRange: [...val.rawOutOfRange] }
              : {}),
            ...(motionCheck
              ? {
                  still: motionCheck.still,
                  restMaxFloor: motionCheck.maxFloor,
                }
              : {}),
          });
          if (valid && val.clip?.kind === "movement") {
            validCount++;
            clips.push(val.clip);
            if (way === "direct") {
              priorLines.push(
                `v${v + 1}: ${summarizeDirectClipForPrompt(val.clip)}`,
              );
            } else {
              const compact = extractCompactJson(r.content);
              if (compact) priorLines.push(`v${v + 1}: ${compact}`);
            }
          }
        } catch (err) {
          if (err instanceof CardStopError) {
            throw err;
          }
          saveRecord({
            taskId,
            prompt,
            rawResponse: "",
            finishReason: "error",
            elapsedMs: 0,
            tps: null,
            error: err instanceof Error ? err.message : "request error",
            valid: false,
          });
        }
      } else {
        if (prev.tps !== null) tpsList.push(prev.tps);
        const val = validateAndRepairClip(
          rawResponse,
          rig,
          `w-${reqId}-${v}`,
          `w-${reqId}-${v}`,
          way,
        );
        if (prev.valid && val.valid && val.clip?.kind === "movement") {
          validCount++;
          clips.push(val.clip);
          if (way === "direct") {
            priorLines.push(
              `v${v + 1}: ${summarizeDirectClipForPrompt(val.clip)}`,
            );
          } else {
            const compact = extractCompactJson(rawResponse);
            if (compact) priorLines.push(`v${v + 1}: ${compact}`);
          }
        }
      }
    }

    // Point 7: report R of all six pairs, not only whether they passed.
    const pairMetrics: {
      pair: string;
      r: number;
      maxFloor: number;
      differ: boolean;
    }[] = [];
    if (clips.length === 4) {
      for (let i = 0; i < 4; i++) {
        for (let j = i + 1; j < 4; j++) {
          const m = measureClipDifference(rig, clips[i]!, clips[j]!, textures);
          pairMetrics.push({ pair: `${i}-${j}`, ...m });
        }
      }
    }
    const meanTps =
      tpsList.length > 0
        ? tpsList.reduce((a, b) => a + b, 0) / tpsList.length
        : null;
    return {
      reqId,
      way,
      temperature: temp,
      validCount,
      allSixDiffer:
        pairMetrics.length === 6 && pairMetrics.every((p) => p.differ),
      pairMetrics,
      meanTps,
    };
  };

  // Point 7: run temp 0.2 and temp 0.7 for BOTH direct and moves across all 3 requests.
  const batches = [];
  for (const way of ["direct", "moves"] as const) {
    for (const temp of [0.2, 0.7]) {
      for (const req of motionRequests) {
        if (Date.now() >= deadlineMs) {
          stoppedByBudget = true;
          break;
        }
        batches.push(await runBatch(req.id, req.text, way, temp));
      }
      if (stoppedByBudget) break;
    }
    if (stoppedByBudget) break;
  }

  // Change request (outside fixed set)
  let changeValid = false;
  const chgTaskId = `warmup:${modelId}:change`;
  if (
    !values["only-generate"] &&
    !existingById.has(chgTaskId) &&
    Date.now() < deadlineMs
  ) {
    const baseClip: Movement = {
      kind: "movement",
      id: "warmup-wag",
      name: "warmup-wag",
      target: rig.target,
      length: 1000,
      strength: 1,
      hold: 0,
      easing: "soft",
      bones: [
        {
          boneId: "tail",
          keys: [
            { at: 0, pose: [0, 0, 0, 1, 1] },
            { at: 0.5, pose: [0, 0, 0.3, 1, 1] },
            { at: 1, pose: [0, 0, 0, 1, 1] },
          ],
        },
      ],
    };
    const chgPrompt = buildChangePrompt(
      baseClip,
      "Swing the tail to the other side first",
    );
    const chgRes = await callChat({
      prompt: chgPrompt,
      seed: 8100,
      temperature: 0.2,
      jsonSchema: { type: "object" },
    });
    try {
      const parsed: unknown = JSON.parse(chgRes.content);
      const doc = readMotion({
        schemaVersion: 1,
        rigs: [rig],
        clips: [parsed],
      });
      const c = doc.clips[0];
      const tailTrack =
        c?.kind === "movement"
          ? c.bones.find((b) => b.boneId === "tail")
          : undefined;
      const firstTurn = tailTrack?.keys.find((k) => Math.abs(k.pose[2]) > 1e-4);
      changeValid =
        c?.kind === "movement" &&
        c.length === baseClip.length &&
        firstTurn !== undefined &&
        firstTurn.pose[2] < 0;
    } catch {
      changeValid = false;
    }
    saveRecord({
      taskId: chgTaskId,
      prompt: chgPrompt,
      rawResponse: chgRes.content,
      finishReason: chgRes.finishReason,
      elapsedMs: chgRes.elapsedMs,
      tps: chgRes.tps,
      error: changeValid ? null : "change check failed",
      valid: changeValid,
    });
  } else {
    changeValid = existingById.get(chgTaskId)?.valid ?? false;
  }

  // Joints picture (outside fixed set: mascot-before.webp)
  let jointsValid = false;
  let jointsMeanNorm: number | null = null;
  let jointsMeanPx: number | null = null;
  const jointsTaskId = `warmup:${modelId}:joints`;
  if (
    !values["only-generate"] &&
    !existingById.has(jointsTaskId) &&
    Date.now() < deadlineMs
  ) {
    const jPrompt = buildJointsPrompt(mascotSubj);
    const jointsRes = await callChat({
      prompt: jPrompt,
      seed: 8200,
      temperature: 0.2,
      jsonSchema: jointsJsonSchema(rig.bones.map((b) => b.name)),
      imagePaths: [mascotImgPath],
    });
    let convertedJoints: { name: string; x: number; y: number }[] | undefined;
    try {
      const jParsed = z
        .object({
          joints: z.array(
            z.object({ name: z.string(), x: z.number(), y: z.number() }),
          ),
        })
        .parse(JSON.parse(jointsRes.content));
      convertedJoints = scaleJointsFrom1000ToPixels(jParsed.joints, 768, 768);
      const baselineJoints = placeJoints({
        variant: rig.variant,
        picture: mascotPx,
      });
      const jScore = scoreJoints(
        mascotSubj.markedJoints,
        convertedJoints,
        baselineJoints,
        mascotSubj.bbox,
      );
      jointsMeanNorm = jScore.modelMeanNorm;
      jointsMeanPx = jScore.modelMeanNorm * mascotSubj.bbox.height;
      jointsValid =
        jParsed.joints.length >= 1 && Number.isFinite(jointsMeanNorm);
    } catch {
      jointsValid = false;
    }
    saveRecord({
      taskId: jointsTaskId,
      prompt: jPrompt,
      rawResponse: jointsRes.content,
      finishReason: jointsRes.finishReason,
      elapsedMs: jointsRes.elapsedMs,
      tps: jointsRes.tps,
      error: jointsValid ? null : "joints check failed",
      valid: jointsValid,
      ...(convertedJoints ? { convertedJoints } : {}),
    });
  } else {
    const prevJ = existingById.get(jointsTaskId);
    jointsValid = prevJ?.valid ?? false;
    if (prevJ?.convertedJoints) {
      const baselineJoints = placeJoints({
        variant: rig.variant,
        picture: mascotPx,
      });
      const jScore = scoreJoints(
        mascotSubj.markedJoints,
        prevJ.convertedJoints,
        baselineJoints,
        mascotSubj.bbox,
      );
      jointsMeanNorm = jScore.modelMeanNorm;
      jointsMeanPx = jScore.modelMeanNorm * mascotSubj.bbox.height;
    }
  }

  // Picture pair (outside fixed set: mascot-before.webp vs mascot-after.webp)
  let pairValid = false;
  const pairTaskId = `warmup:${modelId}:pair`;
  if (
    !values["only-generate"] &&
    !existingById.has(pairTaskId) &&
    Date.now() < deadlineMs
  ) {
    const mascotBeforePath = join(WARMUP_ASSETS_DIR, "mascot-before.webp");
    const mascotAfterPath = join(WARMUP_ASSETS_DIR, "mascot-after.webp");
    const pPrompt = buildPairDiffPrompt("Mascot");
    const pairRes = await callChat({
      prompt: pPrompt,
      seed: 8300,
      temperature: 0.2,
      jsonSchema: pictureDiffJsonSchema,
      imagePaths: [mascotBeforePath, mascotAfterPath],
    });
    try {
      const pParsed = z
        .object({ changes: z.array(z.string()) })
        .parse(JSON.parse(pairRes.content));
      pairValid = pParsed.changes.length >= 1;
    } catch {
      pairValid = false;
    }
    saveRecord({
      taskId: pairTaskId,
      prompt: pPrompt,
      rawResponse: pairRes.content,
      finishReason: pairRes.finishReason,
      elapsedMs: pairRes.elapsedMs,
      tps: pairRes.tps,
      error: pairValid ? null : "pair check failed",
      valid: pairValid,
    });
  } else {
    pairValid = existingById.get(pairTaskId)?.valid ?? false;
  }

  const failures = Array.from(existingById.values())
    .filter((r) => !r.valid)
    .map((r) => ({
      taskId: r.taskId,
      finishReason: r.finishReason,
      error: r.error,
    }));

  const allRecs = Array.from(existingById.values());
  const stillCount = allRecs.filter((r) => r.still).length;
  const repairedCount = allRecs.filter((r) => (r.repairCount ?? 0) > 0).length;

  const report = {
    modelId,
    loaded: true,
    loadMs,
    vramMb,
    modelSettings,
    thinkingCheck,
    stoppedByBudget,
    completedNow,
    totalRecords: existingById.size,
    stillCount,
    repairedCount,
    failures,
    batches,
    changeValid,
    jointsValid,
    jointsMeanNorm,
    jointsMeanPx,
    pairValid,
  };
  writeFileSync(
    join(stateDir, "warmup-report.json"),
    JSON.stringify(report, null, 2),
    "utf8",
  );
  console.log(JSON.stringify(report, null, 2));
} catch (err) {
  if (err instanceof CardStopError) {
    console.error("stopped: the card is asked for");
    process.exitCode = 5;
  } else {
    throw err;
  }
} finally {
  await stopServer();
}
