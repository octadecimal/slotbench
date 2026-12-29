import { existsSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { z } from "zod";
import {
  normalizeJointId,
  type Point2D,
  type Slice10BoneSpec,
} from "./kinds.js";
import type { JointMap } from "./measurements.js";
import { FIXED_RIGBUILD_OPTIONS, tryBuildRigFromDir } from "./rigbuild.js";

export type { Slice10BoneSpec } from "./kinds.js";

export const DEFAULT_LLAMA_URL = "http://127.0.0.1:8080";
export const DEFAULT_JOINTS_MODEL = "Qwen4-35B-A3B";
export const SLICE10_JOINTS_SEED_BASE = 3000;

export function slice10JointsSeed(index: number): number {
  if (!Number.isInteger(index) || index < 0) {
    throw new Error(`Invalid Slice 10 joints seed index: ${String(index)}`);
  }
  return SLICE10_JOINTS_SEED_BASE + index;
}

export type JointPlacementMethod = "shapes" | "model";

export type JointPlacementResult = {
  ok: boolean;
  reason?: string;
  method: JointPlacementMethod;
  joints: JointMap;
  rawJoints?: JointMap;
  tips?: JointMap;
  rawResponse?: string;
};

export const SLICE10_JOINTS_SETTINGS = Object.freeze({
  imageSize: 768,
  temperature: 0.2,
  maxTokens: 3072,
  ctxSize: 8192,
  thinking: false,
  parallel: 1,
  imageMinTokens: 1024,
  nCpuMoe: 24,
});

/**
 * Way 1: Place joints from shapes alone using the frozen `FIXED_RIGBUILD_OPTIONS`.
 */
export async function placeJointsByShapes(
  inputDir: string,
): Promise<JointPlacementResult> {
  const res = await tryBuildRigFromDir(inputDir, FIXED_RIGBUILD_OPTIONS);
  if (!res.ok) {
    return {
      ok: false,
      reason: res.reason,
      method: "shapes",
      joints: {
        neck: res.neck,
        feet: res.feet,
      },
    };
  }
  const joints: Record<string, Point2D> = {};
  for (const bone of res.outputs.rig.bones) {
    joints[normalizeJointId(bone.id)] = bone.joint;
  }
  return { ok: true, method: "shapes", joints };
}

/**
 * Exact Slice 10 `buildJointsPrompt` wording from `apps/animatica/trials/motion/src/prompts.ts`.
 */
export function buildSlice10JointsPrompt(params: {
  name: string;
  kind: string;
  markedJoints: readonly Slice10BoneSpec[];
}): string {
  const boneList = params.markedJoints
    .map(
      (b) =>
        `- ${b.name}: ${b.description}${b.parentId ? ` (child of ${b.parentId})` : " (root)"}`,
    )
    .join("\n");
  return [
    `Locate the joint pivots (and optional far tips) in the attached 768x768 image. The pivot is the point where the part joins its parent and turns, and the tip is its far end.`,
    `Normalized coordinate scale: return x, y (and optional tipX, tipY) from 0 to 1000 in both directions (0 = left/top edge, 1000 = right/bottom edge of the picture).`,
    `Subject: ${params.name} (${params.kind}).`,
    `Required bone names (return all ${params.markedJoints.length} in "joints"):\n${boneList}`,
    `Respond ONLY with compact valid JSON on a single line (no extra whitespace or markdown) matching the schema.`,
  ].join("\n\n");
}

/**
 * Exact Slice 10 `jointsJsonSchema` from `apps/animatica/trials/motion/src/schemas.ts`.
 */
export function buildSlice10JointsSchema(boneNames: readonly string[]) {
  return {
    type: "object",
    additionalProperties: false,
    required: ["joints"],
    properties: {
      joints: {
        type: "array",
        minItems: boneNames.length,
        maxItems: boneNames.length,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["name", "x", "y"],
          properties: {
            name: { type: "string", enum: [...boneNames] },
            x: { type: "number", minimum: 0, maximum: 1000 },
            y: { type: "number", minimum: 0, maximum: 1000 },
            tipX: { type: "number", minimum: 0, maximum: 1000 },
            tipY: { type: "number", minimum: 0, maximum: 1000 },
          },
        },
      },
    },
  };
}

const ModelJointsArraySchema = z.strictObject({
  joints: z.array(
    z.strictObject({
      name: z.string(),
      x: z.number().finite().min(0).max(1000),
      y: z.number().finite().min(0).max(1000),
      tipX: z.number().finite().min(0).max(1000).optional(),
      tipY: z.number().finite().min(0).max(1000).optional(),
    }),
  ),
});

export type ParsedModelJoints = {
  rawJoints: Record<string, Point2D>;
  canonicalJoints: Record<string, Point2D>;
  tips: Record<string, Point2D>;
};

/**
 * Parse and scale 0..1000 normalized model coordinates into pixel coordinates.
 * Rejects duplicate joint names, missing expected joints, and unexpected extra joints.
 */
export function parseAndScaleModelJointsDetailed(
  rawText: string,
  width: number,
  height: number,
  expectedJointNames?: readonly string[],
): ParsedModelJoints {
  const trimmed = rawText.trim();
  const fence = /```(?:json)?\s*([\s\S]*?)\s*```/i.exec(trimmed);
  const jsonText = fence?.[1] ? fence[1].trim() : trimmed;
  const parsed: unknown = JSON.parse(jsonText);
  const validated = ModelJointsArraySchema.parse(parsed);
  const rawJoints: Record<string, Point2D> = {};
  const canonicalJoints: Record<string, Point2D> = {};
  const tips: Record<string, Point2D> = {};

  for (const item of validated.joints) {
    if (Object.hasOwn(rawJoints, item.name)) {
      throw new Error(`Duplicate joint name in model response: "${item.name}"`);
    }
    const pt: Point2D = [
      Math.round((item.x / 1000) * width),
      Math.round((item.y / 1000) * height),
    ];
    rawJoints[item.name] = pt;
    const canon = normalizeJointId(item.name);
    if (Object.hasOwn(canonicalJoints, canon)) {
      throw new Error(
        `Duplicate canonical joint "${canon}" in model response ("${item.name}")`,
      );
    }
    canonicalJoints[canon] = pt;
    if (item.tipX !== undefined && item.tipY !== undefined) {
      tips[canon] = [
        Math.round((item.tipX / 1000) * width),
        Math.round((item.tipY / 1000) * height),
      ];
    }
  }

  if (expectedJointNames) {
    const expectedSet = new Set(expectedJointNames);
    const extra = Object.keys(rawJoints).filter((n) => !expectedSet.has(n));
    if (extra.length > 0) {
      throw new Error(
        `Unexpected extra joints in model response: ${extra.join(", ")}`,
      );
    }
    const missing = expectedJointNames.filter(
      (n) => !Object.hasOwn(rawJoints, n),
    );
    if (missing.length > 0) {
      throw new Error(
        `Missing expected joints in model response: ${missing.join(", ")}`,
      );
    }
  }

  return { rawJoints, canonicalJoints, tips };
}

export function parseAndScaleModelJoints(
  rawText: string,
  width: number,
  height: number,
  expectedJointNames?: readonly string[],
): JointMap {
  return parseAndScaleModelJointsDetailed(
    rawText,
    width,
    height,
    expectedJointNames,
  ).rawJoints;
}

const ChatCompletionSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string(),
        }),
      }),
    )
    .min(1),
});

export type LlamaJointsRequestBody = {
  model: string;
  seed: number;
  temperature: number;
  max_tokens: number;
  chat_template_kwargs: { enable_thinking: boolean };
  response_format: {
    type: "json_schema";
    json_schema: {
      name: "answer";
      strict: true;
      schema: ReturnType<typeof buildSlice10JointsSchema>;
    };
  };
  messages: [
    {
      role: "user";
      content: [
        { type: "image_url"; image_url: { url: string } },
        { type: "text"; text: string },
      ];
    },
  ];
};

export function computeLlamaJointsRequestHash(params: {
  characterName: string;
  characterKind: string;
  bones: readonly Slice10BoneSpec[];
  seed: number;
  nativeSize: { width: number; height: number };
  model?: string;
}): string {
  const model = params.model ?? DEFAULT_JOINTS_MODEL;
  const prompt = buildSlice10JointsPrompt({
    name: params.characterName,
    kind: params.characterKind,
    markedJoints: params.bones,
  });
  const expectedNames = params.bones.map((b) => b.name);
  const schema = buildSlice10JointsSchema(expectedNames);
  return createHash("sha256")
    .update(
      JSON.stringify({
        backend: "llama",
        kind: "slice10-joints",
        model,
        seed: params.seed,
        nativeSize: params.nativeSize,
        settings: SLICE10_JOINTS_SETTINGS,
        prompt,
        schema,
      }),
    )
    .digest("hex");
}

export async function prepareLlamaJointsRequest(params: {
  imageBytes: Buffer;
  characterName: string;
  characterKind: string;
  bones: readonly Slice10BoneSpec[];
  seed: number;
  model?: string;
}): Promise<{
  body: LlamaJointsRequestBody;
  expectedNames: readonly string[];
  prompt: string;
  schema: ReturnType<typeof buildSlice10JointsSchema>;
}> {
  const resized768 = await sharp(params.imageBytes)
    .resize(
      SLICE10_JOINTS_SETTINGS.imageSize,
      SLICE10_JOINTS_SETTINGS.imageSize,
      { fit: "fill" },
    )
    .png()
    .toBuffer();
  const imageBase64 = resized768.toString("base64");
  const prompt = buildSlice10JointsPrompt({
    name: params.characterName,
    kind: params.characterKind,
    markedJoints: params.bones,
  });
  const expectedNames = params.bones.map((b) => b.name);
  const schema = buildSlice10JointsSchema(expectedNames);
  const body: LlamaJointsRequestBody = {
    model: params.model ?? DEFAULT_JOINTS_MODEL,
    seed: params.seed,
    temperature: SLICE10_JOINTS_SETTINGS.temperature,
    max_tokens: SLICE10_JOINTS_SETTINGS.maxTokens,
    chat_template_kwargs: {
      enable_thinking: SLICE10_JOINTS_SETTINGS.thinking,
    },
    response_format: {
      type: "json_schema",
      json_schema: {
        name: "answer",
        strict: true,
        schema,
      },
    },
    messages: [
      {
        role: "user",
        content: [
          {
            type: "image_url",
            image_url: { url: `data:image/png;base64,${imageBase64}` },
          },
          { type: "text", text: prompt },
        ],
      },
    ],
  };
  return { body, expectedNames, prompt, schema };
}

export function parseLlamaChatCompletionJoints(params: {
  responseBody: unknown;
  outputWidth: number;
  outputHeight: number;
  expectedNames: readonly string[];
}): { rawResponse: string; parsed: ParsedModelJoints } {
  const completion = ChatCompletionSchema.parse(params.responseBody);
  const rawResponse = completion.choices[0]?.message.content ?? "";
  const parsed = parseAndScaleModelJointsDetailed(
    rawResponse,
    params.outputWidth,
    params.outputHeight,
    params.expectedNames,
  );
  return { rawResponse, parsed };
}

/**
 * Direct helper to call Slice 10's llama-server joints endpoint.
 * Production runs must go through `runCardJobs` so shared turn, budget, pending record,
 * and marks controls apply uniformly.
 */
export async function placeJointsByModel(params: {
  imagePath: string;
  characterName: string;
  characterKind: string;
  bones: readonly Slice10BoneSpec[];
  outputWidth?: number;
  outputHeight?: number;
  seed?: number;
  timeoutMs?: number;
  cardStopPath?: string;
  serverUrl?: string;
  model?: string;
  fetchImpl?: typeof fetch;
}): Promise<JointPlacementResult> {
  if (params.cardStopPath && existsSync(params.cardStopPath)) {
    return {
      ok: false,
      reason: "stopped by card-stop.txt",
      method: "model",
      joints: {},
    };
  }

  const imageBytes = readFileSync(params.imagePath);
  const meta = await sharp(imageBytes).metadata();
  const outputWidth = params.outputWidth ?? meta.width ?? 1024;
  const outputHeight = params.outputHeight ?? meta.height ?? 1024;

  const serverUrl = params.serverUrl ?? DEFAULT_LLAMA_URL;
  const fetchFn = params.fetchImpl ?? fetch;
  const timeoutMs = params.timeoutMs ?? 60_000;
  const seed = params.seed ?? SLICE10_JOINTS_SEED_BASE;

  const prepared = await prepareLlamaJointsRequest({
    imageBytes,
    characterName: params.characterName,
    characterKind: params.characterKind,
    bones: params.bones,
    seed,
    ...(params.model ? { model: params.model } : {}),
  });

  if (params.cardStopPath && existsSync(params.cardStopPath)) {
    return {
      ok: false,
      reason: "stopped by card-stop.txt",
      method: "model",
      joints: {},
    };
  }

  const response = await fetchFn(`${serverUrl}/v1/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify(prepared.body),
  });

  if (!response.ok) {
    throw new Error(
      `Joint model request failed: ${response.status} ${response.statusText}`,
    );
  }

  const body: unknown = await response.json();
  const { rawResponse, parsed } = parseLlamaChatCompletionJoints({
    responseBody: body,
    outputWidth,
    outputHeight,
    expectedNames: prepared.expectedNames,
  });
  return {
    ok: true,
    method: "model",
    joints: parsed.canonicalJoints,
    rawJoints: parsed.rawJoints,
    ...(Object.keys(parsed.tips).length > 0 ? { tips: parsed.tips } : {}),
    rawResponse,
  };
}
