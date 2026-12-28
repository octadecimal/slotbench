import { MOVE_NAMES } from "./moves.js";

const poseJsonSchema = {
  type: "array",
  items: { type: "number" },
  minItems: 5,
  maxItems: 5,
};

const keyframeJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["at", "pose"],
  properties: {
    at: { type: "number", minimum: 0, maximum: 1 },
    pose: poseJsonSchema,
  },
};

export function directMovementJsonSchema(boneIds: readonly string[]) {
  return {
    type: "object",
    additionalProperties: false,
    required: ["length", "strength", "hold", "easing", "bones"],
    properties: {
      length: { type: "number", minimum: 200, maximum: 15000 },
      strength: { type: "number", minimum: 0, maximum: 2 },
      hold: { type: "number", minimum: 0, maximum: 5000 },
      easing: { type: "string", enum: ["even", "soft", "snappy", "bouncy"] },
      loop: {
        type: "object",
        additionalProperties: false,
        required: ["start", "end"],
        properties: {
          start: { type: "number", minimum: 0 },
          end: { type: "number", minimum: 100 },
        },
      },
      whole: {
        type: "array",
        minItems: 2,
        maxItems: 8,
        items: keyframeJsonSchema,
      },
      bones: {
        type: "array",
        minItems: 1,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["boneId", "keys"],
          properties: {
            boneId: { type: "string", enum: [...boneIds] },
            keys: {
              type: "array",
              minItems: 2,
              maxItems: 8,
              items: keyframeJsonSchema,
            },
          },
        },
      },
    },
  };
}

export function moveSelectionJsonSchema(boneIds: readonly string[]) {
  return {
    type: "object",
    additionalProperties: false,
    required: [
      "move",
      "boneIds",
      "lengthMs",
      "holdMs",
      "strength",
      "easing",
      "loop",
    ],
    properties: {
      move: { type: "string", enum: [...MOVE_NAMES] },
      secondaryMove: { type: "string", enum: [...MOVE_NAMES] },
      boneIds: {
        type: "array",
        minItems: 1,
        items: { type: "string", enum: [...boneIds] },
      },
      secondaryBoneIds: {
        type: "array",
        items: { type: "string", enum: [...boneIds] },
      },
      direction: { type: "string", enum: ["left", "right"] },
      lengthMs: { type: "integer", minimum: 300, maximum: 10000 },
      holdMs: { type: "integer", minimum: 0, maximum: 3000 },
      strength: { type: "number", minimum: 0.1, maximum: 2 },
      easing: { type: "string", enum: ["even", "soft", "snappy", "bouncy"] },
      loop: { type: "boolean" },
    },
  };
}

export function jointsJsonSchema(boneNames: readonly string[]) {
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

export const pictureDiffJsonSchema = {
  type: "object",
  additionalProperties: false,
  required: ["changes"],
  properties: {
    changes: {
      type: "array",
      minItems: 0,
      maxItems: 8,
      items: { type: "string", minLength: 3, maxLength: 160 },
    },
  },
};
