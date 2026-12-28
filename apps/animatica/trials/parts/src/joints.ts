import { readFileSync } from "node:fs";
import { z } from "zod";
import type { JointMap, Point2D } from "./measurements.js";
import { buildRigFromDir, type RigBuildOptions } from "./rigbuild.js";

export type JointPlacementMethod = "shapes" | "model";

export type JointPlacementResult = {
  method: JointPlacementMethod;
  joints: JointMap;
  rawResponse?: string;
};

const NormalizedPointSchema = z.tuple([
  z.number().finite().min(0).max(1000),
  z.number().finite().min(0).max(1000),
]);

const ModelJointsResponseSchema = z.object({
  joints: z.record(z.string().min(1), NormalizedPointSchema),
});

/**
 * Way 1: Place joints from shapes alone (the Slice 3a / `rigbuild` method).
 */
export async function placeJointsByShapes(
  inputDir: string,
  options: RigBuildOptions = {},
): Promise<JointPlacementResult> {
  const { rig } = await buildRigFromDir(inputDir, options);
  const joints: Record<string, Point2D> = {};
  for (const bone of rig.bones) {
    if (bone.id === "head") joints["neck"] = bone.joint;
    else if (bone.id === "left-arm") joints["left-shoulder"] = bone.joint;
    else if (bone.id === "right-arm") joints["right-shoulder"] = bone.joint;
    else if (bone.id === "tail") joints["tail-root"] = bone.joint;
    else if (bone.id === "body") joints["feet"] = bone.joint;
  }
  return { method: "shapes", joints };
}

/**
 * Build the Slice 10 joint-placement prompt for `Qwen4-35B-A3B` (0..1000 coordinates).
 */
export function buildSlice10JointsPrompt(
  characterName: string,
  jointIds: readonly string[],
): string {
  return [
    `Locate the anatomical joints of the character "${characterName}" in this image.`,
    "Return ONLY valid JSON with no markdown fences, matching:",
    `{"joints": { ${jointIds.map((id) => `"${id}": [x, y]`).join(", ")} }}`,
    "Coordinates must be integers in [0, 1000] where [0, 0] is top-left and [1000, 1000] is bottom-right.",
    "left-shoulder and right-shoulder use viewer's left and right.",
  ].join("\n");
}

/**
 * Parse and scale 0..1000 normalized model coordinates into pixel coordinates.
 */
export function parseAndScaleModelJoints(
  rawText: string,
  width: number,
  height: number,
): JointMap {
  const trimmed = rawText.trim();
  const fence = /```(?:json)?\s*([\s\S]*?)\s*```/i.exec(trimmed);
  const jsonText = fence?.[1] ? fence[1].trim() : trimmed;
  const parsed: unknown = JSON.parse(jsonText);
  const validated = ModelJointsResponseSchema.parse(parsed);
  const scaled: Record<string, Point2D> = {};
  for (const [id, [nx, ny]] of Object.entries(validated.joints)) {
    scaled[id] = [
      Math.round((nx / 1000) * width),
      Math.round((ny / 1000) * height),
    ];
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
 */
export async function placeJointsByModel(params: {
  imagePath: string;
  characterName: string;
  jointIds: readonly string[];
  width: number;
  height: number;
  serverUrl?: string;
  model?: string;
  fetchImpl?: typeof fetch;
}): Promise<JointPlacementResult> {
  const serverUrl = params.serverUrl ?? "http://127.0.0.1:8080";
  const fetchFn = params.fetchImpl ?? fetch;
  const imageBase64 = readFileSync(params.imagePath).toString("base64");
  const prompt = buildSlice10JointsPrompt(
    params.characterName,
    params.jointIds,
  );

  const response = await fetchFn(`${serverUrl}/v1/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: params.model ?? "Qwen4-35B-A3B",
      temperature: 0.2,
      max_tokens: 512,
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: prompt },
            {
              type: "image_url",
              image_url: { url: `data:image/png;base64,${imageBase64}` },
            },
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
    params.width,
    params.height,
  );
  return { method: "model", joints, rawResponse };
}
