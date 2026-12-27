import { execSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";
import { readMotion, type Movement } from "@slotbench/motion";
import { buildRig } from "@slotbench/motion/build";
import {
  buildChangePrompt,
  buildDirectGenerationPrompt,
  buildJointsPrompt,
  buildMoveSelectionPrompt,
  buildPairDiffPrompt,
} from "./prompts.js";
import {
  buildLlamaServerArgs,
  getModelSettingsForModel,
  verifyLlamaServerState,
} from "./runner.js";
import {
  directMovementJsonSchema,
  jointsJsonSchema,
  moveSelectionJsonSchema,
  pictureDiffJsonSchema,
} from "./schemas.js";
import {
  scoreFourVersionsDifferVisibly,
  validateAndRepairClip,
} from "./scoring.js";
import { preloadWebpPixels } from "./subjects.js";
import type { FrameBuffer } from "./rasterizer.js";
import type { ModelSettings, SubjectDef } from "./types.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..", "..", "..", "..");
const EVIDENCE_DIR = join(
  REPO_ROOT,
  "docs",
  "plans",
  "evidence",
  "animatica-foundation",
  "motion-trial",
);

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
  },
});

const modelId = values.model ?? "";
const modelPath = values["model-path"] ?? "";
const mmprojPath = values["mmproj-path"];
const baseUrl = values["base-url"];
const stateDir = values["state-dir"] ?? "";
if (!modelId || !modelPath || !stateDir) {
  throw new Error("--model, --model-path, and --state-dir are required");
}

const baseSettings = getModelSettingsForModel(modelId);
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
  jsonSchema: Record<string, unknown>;
  imagePaths?: string[];
}) {
  const sharp = (await import("sharp")).default;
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

  const t0 = Date.now();
  const res = await fetch(`${baseUrl}/v1/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(60_000),
    body: JSON.stringify({
      model: modelId,
      seed: args.seed,
      temperature: args.temperature,
      max_tokens: modelSettings.maxTokens,
      chat_template_kwargs: { enable_thinking: modelSettings.thinking },
      messages: [{ role: "user", content: contentParts }],
      response_format: {
        type: "json_schema",
        json_schema: { name: "answer", strict: true, schema: args.jsonSchema },
      },
    }),
  });
  const elapsedMs = Date.now() - t0;
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  }
  const RespSchema = z.object({
    choices: z
      .array(
        z.object({
          finish_reason: z.string().optional(),
          message: z.object({ content: z.string().optional() }).optional(),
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
  const content = data.choices?.[0]?.message?.content ?? "";
  const finishReason = data.choices?.[0]?.finish_reason ?? "unknown";
  const tps =
    data.timings?.predicted_per_second ??
    (data.usage?.completion_tokens && elapsedMs > 0
      ? (data.usage.completion_tokens * 1000) / elapsedMs
      : null);
  return { content, finishReason, elapsedMs, tps };
}

mkdirSync(stateDir, { recursive: true });
const tLoad0 = Date.now();

try {
  const proc = spawn(values["llama-bin"], serverArgs, {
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
  const loadMs = Date.now() - tLoad0;
  writeFileSync(join(stateDir, "llama-server.log"), serverLog, "utf8");
  const verification = await verifyLlamaServerState({
    baseUrl,
    logText: serverLog,
    modelSettings,
  });
  const vramMb = queryGpuMemMb();

  // Build calibration lantern subject (outside the fixed set).
  const lanternPx = await preloadWebpPixels("gen-lantern");
  const rigBuild = buildRig({
    variant: {
      id: "gen-lantern:base",
      assetId: "gen-lantern",
      sourceId: "gen-lantern",
      crop: {
        source: { width: lanternPx.width, height: lanternPx.height },
        region: {
          x: 0,
          y: 0,
          width: lanternPx.width,
          height: lanternPx.height,
        },
        output: { width: lanternPx.width, height: lanternPx.height },
      },
      pivot: { x: lanternPx.width / 2, y: lanternPx.height / 2 },
    },
    picture: lanternPx,
    target: { kind: "symbol", id: "gen-lantern" },
    bones: [
      {
        id: "housing",
        name: "Lantern Housing",
        joint: { x: 256, y: 120 },
        tip: { x: 256, y: 310 },
      },
      {
        id: "tassel",
        name: "Lantern Tassel",
        parentId: "housing",
        joint: { x: 256, y: 330 },
        tip: { x: 256, y: 450 },
      },
    ],
  });
  const rig = rigBuild.rig;
  const lanternSubj: SubjectDef = {
    id: "gen-lantern",
    name: "Paper Lantern",
    kind: "prop",
    source: "comfyui",
    sourceDetail: "calibration-outside-fixed-set",
    imageRelPath: "subjects/gen-lantern.webp",
    bbox: { x: 128, y: 60, width: 256, height: 400 },
    markedJoints: [
      {
        id: "housing",
        name: "Lantern Housing",
        description: "top loop",
        joint: { x: 256, y: 120 },
        tip: { x: 256, y: 310 },
      },
      {
        id: "tassel",
        name: "Lantern Tassel",
        description: "bottom tassel",
        parentId: "housing",
        joint: { x: 256, y: 330 },
        tip: { x: 256, y: 450 },
      },
    ],
    rig,
  };
  const textures = new Map<string, FrameBuffer>([
    [
      "gen-lantern:base",
      {
        width: lanternPx.width,
        height: lanternPx.height,
        data: lanternPx.data,
      },
    ],
  ]);
  const boneIds = rig.bones.map((b) => b.id);

  // 1) Direct way: temp 0.2 vs temp 0.7 (4 versions each)
  const runBatch = async (way: "direct" | "moves", temp: number) => {
    const clips: Movement[] = [];
    const tpsList: number[] = [];
    let validCount = 0;
    for (let v = 0; v < 4; v++) {
      const prompt =
        way === "direct"
          ? buildDirectGenerationPrompt(
              lanternSubj,
              "sway gently in a warm evening breeze",
              v,
            )
          : buildMoveSelectionPrompt(
              lanternSubj,
              "sway gently in a warm evening breeze",
              v,
            );
      const schema =
        way === "direct"
          ? directMovementJsonSchema(boneIds)
          : moveSelectionJsonSchema(boneIds);
      const r = await callChat({
        prompt,
        seed: 8000 + v,
        temperature: temp,
        jsonSchema: schema,
      });
      if (r.tps !== null) tpsList.push(r.tps);
      const val = validateAndRepairClip(
        r.content,
        rig,
        `w-${v}`,
        `w-${v}`,
        way,
      );
      if (val.valid && val.clip?.kind === "movement") {
        validCount++;
        clips.push(val.clip);
      }
    }
    const differ =
      clips.length === 4
        ? scoreFourVersionsDifferVisibly(rig, clips, textures)
        : { passed: false, minR: 0, minFloor: 0, pairsDiffering: 0 };
    const meanTps =
      tpsList.length > 0
        ? tpsList.reduce((a, b) => a + b, 0) / tpsList.length
        : null;
    return { validCount, differ, meanTps };
  };

  const direct02 = await runBatch("direct", 0.2);
  const direct07 = await runBatch("direct", 0.7);
  const moves02 = await runBatch("moves", 0.2);

  // 2) Change request (outside fixed set)
  const baseClip: Movement = {
    kind: "movement",
    id: "warmup-sway",
    name: "warmup-sway",
    target: rig.target,
    length: 1000,
    strength: 1,
    hold: 0,
    easing: "soft",
    bones: [
      {
        boneId: "tassel",
        keys: [
          { at: 0, pose: [0, 0, 0, 1, 1] },
          { at: 0.5, pose: [0, 0, 0.3, 1, 1] },
          { at: 1, pose: [0, 0, 0, 1, 1] },
        ],
      },
    ],
  };
  const chgRes = await callChat({
    prompt: buildChangePrompt(
      baseClip,
      "Make this lantern sway twice as long.",
    ),
    seed: 8100,
    temperature: 0.2,
    jsonSchema: { type: "object" },
  });
  let changeValid = false;
  try {
    const parsed: unknown = JSON.parse(chgRes.content);
    const doc = readMotion({ schemaVersion: 1, rigs: [rig], clips: [parsed] });
    const c = doc.clips[0];
    changeValid =
      c?.kind === "movement" && c.length >= 1800 && c.length <= 2200;
  } catch {
    changeValid = false;
  }

  // 3) Joints picture (outside fixed set)
  const lanternImgPath = join(EVIDENCE_DIR, "subjects", "gen-lantern.webp");
  const jointsRes = await callChat({
    prompt: buildJointsPrompt(lanternSubj),
    seed: 8200,
    temperature: 0.2,
    jsonSchema: jointsJsonSchema(rig.bones.map((b) => b.name)),
    imagePaths: [lanternImgPath],
  });
  let jointsValid = false;
  try {
    const jParsed = z
      .object({
        joints: z.array(
          z.object({ name: z.string(), x: z.number(), y: z.number() }),
        ),
      })
      .parse(JSON.parse(jointsRes.content));
    jointsValid = jParsed.joints.length >= 1;
  } catch {
    jointsValid = false;
  }

  // 4) Picture pair (outside fixed set)
  const palmImgPath = join(EVIDENCE_DIR, "subjects", "gen-palm.webp");
  const pairRes = await callChat({
    prompt: buildPairDiffPrompt("calibration pair"),
    seed: 8300,
    temperature: 0.2,
    jsonSchema: pictureDiffJsonSchema,
    imagePaths: [lanternImgPath, palmImgPath],
  });
  let pairValid = false;
  try {
    const pParsed = z
      .object({ changes: z.array(z.string()) })
      .parse(JSON.parse(pairRes.content));
    pairValid = pParsed.changes.length >= 1;
  } catch {
    pairValid = false;
  }

  const report = {
    modelId,
    loaded: true,
    loadMs,
    vramMb,
    verification,
    direct02,
    direct07,
    moves02,
    changeValid,
    jointsValid,
    pairValid,
  };
  writeFileSync(
    join(stateDir, "warmup-report.json"),
    JSON.stringify(report, null, 2),
    "utf8",
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  await stopServer();
}
