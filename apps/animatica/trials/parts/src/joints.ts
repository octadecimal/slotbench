import { existsSync, readFileSync } from "node:fs";
import sharp from "sharp";
import { z } from "zod";
import type { JointMap, Point2D } from "./measurements.js";
import { FIXED_RIGBUILD_OPTIONS, tryBuildRigFromDir } from "./rigbuild.js";
import { DEFAULT_CARD_STOP_PATH } from "./runner.js";

export type JointPlacementMethod = "shapes" | "model";

export type JointPlacementResult = {
  ok: boolean;
  reason?: string;
  method: JointPlacementMethod;
  joints: JointMap;
  rawResponse?: string;
};

export type Slice10BoneSpec = {
  name: string;
  description: string;
  parentId?: string;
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
    if (bone.id === "head") joints["neck"] = bone.joint;
    else if (bone.id === "left-arm") joints["left-shoulder"] = bone.joint;
    else if (bone.id === "right-arm") joints["right-shoulder"] = bone.joint;
    else if (bone.id === "tail") joints["tail-root"] = bone.joint;
    else if (bone.id === "body") joints["feet"] = bone.joint;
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

const ModelJointsArraySchema = z.object({
  joints: z.array(
    z.object({
      name: z.string(),
      x: z.number().finite().min(0).max(1000),
      y: z.number().finite().min(0).max(1000),
      tipX: z.number().finite().min(0).max(1000).optional(),
      tipY: z.number().finite().min(0).max(1000).optional(),
    }),
  ),
});

/**
 * Parse and scale 0..1000 normalized model coordinates into pixel coordinates.
 * Rejects duplicate joint names and missing expected joints.
 */
export function parseAndScaleModelJoints(
  rawText: string,
  width: number,
  height: number,
  expectedJointNames?: readonly string[],
): JointMap {
  const trimmed = rawText.trim();
  const fence = /```(?:json)?\s*([\s\S]*?)\s*```/i.exec(trimmed);
  const jsonText = fence?.[1] ? fence[1].trim() : trimmed;
  const parsed: unknown = JSON.parse(jsonText);
  const validated = ModelJointsArraySchema.parse(parsed);
  const scaled: Record<string, Point2D> = {};

  for (const item of validated.joints) {
    if (Object.hasOwn(scaled, item.name)) {
      throw new Error(`Duplicate joint name in model response: "${item.name}"`);
    }
    scaled[item.name] = [
      Math.round((item.x / 1000) * width),
      Math.round((item.y / 1000) * height),
    ];
  }

  if (expectedJointNames) {
    const missing = expectedJointNames.filter((n) => !Object.hasOwn(scaled, n));
    if (missing.length > 0) {
      throw new Error(
        `Missing expected joints in model response: ${missing.join(", ")}`,
      );
    }
  }

  return scaled;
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

/**
 * Way 2: Place joints using Slice 10's local vision model (`Qwen4-35B-A3B` via llama.cpp).
 * Preserves exact Slice 10 request ordering (image_url first, text second), fixed seed,
 * stop-file check, request deadline, duplicate rejection, and complete joint set validation.
 */
export async function placeJointsByModel(params: {
  imagePath: string;
  characterName: string;
  characterKind: string;
  bones: readonly Slice10BoneSpec[];
  outputWidth: number;
  outputHeight: number;
  seed?: number;
  timeoutMs?: number;
  cardStopPath?: string;
  serverUrl?: string;
  model?: string;
  fetchImpl?: typeof fetch;
}): Promise<JointPlacementResult> {
  const cardStopPath = params.cardStopPath ?? DEFAULT_CARD_STOP_PATH;
  if (existsSync(cardStopPath)) {
    return {
      ok: false,
      reason: "stopped by card-stop.txt",
      method: "model",
      joints: {},
    };
  }

  const serverUrl = params.serverUrl ?? "http://127.0.0.1:8080";
  const fetchFn = params.fetchImpl ?? fetch;
  const timeoutMs = params.timeoutMs ?? 60_000;
  const seed = params.seed ?? 3000;

  const resized768 = await sharp(readFileSync(params.imagePath))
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

  const response = await fetchFn(`${serverUrl}/v1/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      model: params.model ?? "Qwen4-35B-A3B",
      seed,
      temperature: SLICE10_JOINTS_SETTINGS.temperature,
      max_tokens: SLICE10_JOINTS_SETTINGS.maxTokens,
      chat_template_kwargs: {
        enable_thinking: SLICE10_JOINTS_SETTINGS.thinking,
      },
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "joints",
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
    }),
  });

  if (!response.ok) {
    throw new Error(
      `Joint model request failed: ${response.status} ${response.statusText}`,
    );
  }

  const body: unknown = await response.json();
  const completion = ChatCompletionSchema.parse(body);
  const rawResponse = completion.choices[0]?.message.content ?? "";
  const joints = parseAndScaleModelJoints(
    rawResponse,
    params.outputWidth,
    params.outputHeight,
    expectedNames,
  );
  return { ok: true, method: "model", joints, rawResponse };
}
