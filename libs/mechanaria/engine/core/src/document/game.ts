import { z } from "zod";
import {
  groupSchema,
  sceneIdSchema,
  soundIdSchema,
  soundSchema,
  wordKeySchema,
} from "../contract/index.ts";

export const gameSchema = z
  .strictObject({
    $schema: z.string().optional(),
    schemaVersion: z.literal(1),
    title: z.string().min(1),
    math: z
      .strictObject({
        identity: z
          .string()
          .regex(/^[0-9a-f]{64}$/)
          .describe("The `mathHash` in the package's manifest."),
      })
      .describe("The math the game is made for."),
    scenes: z
      .record(
        sceneIdSchema,
        z.strictObject({
          revision: z.string().min(1),
          plays: z
            .array(soundIdSchema)
            .default([])
            .describe("The sounds that play while the scene is on stage."),
          idle: z
            .record(
              z.string().regex(/^(?!__proto__$).+/),
              z.union([z.string().min(1), z.null()]),
            )
            .optional()
            .describe(
              "The idle clip name for each element while nothing else plays on it. Null disables idle; omitted defaults to `idle`.",
            ),
        }),
      )
      .describe("Each scene of the game, pinned to one revision."),
    stage: z
      .array(sceneIdSchema)
      .describe("The scenes on stage at the start, front first."),
    sounds: z
      .record(
        soundIdSchema,
        soundSchema.extend({
          placeholder: z
            .boolean()
            .default(false)
            .describe("Copied from a module's template and not replaced yet."),
        }),
      )
      .default({})
      .describe("The sound bank. The asset manifest has each file."),
    limiter: z
      .strictObject({
        threshold: z.number().min(-100).max(0).describe("In decibels."),
        knee: z.number().min(0).max(40).describe("In decibels."),
        ratio: z.number().min(1).max(20),
        attack: z.number().min(0).max(1).describe("In seconds."),
        release: z.number().min(0).max(1).describe("In seconds."),
      })
      .optional()
      .describe(
        "Holds loud sounds down, last before the speakers, after the player's volumes. It is the browser's compressor: below the threshold it scales every quiet sound by the same constant factor and compresses nothing.",
      ),
    text: z
      .record(
        z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/),
        z.record(wordKeySchema, z.string()),
      )
      .default({})
      .describe("The words of each language, by key."),
    frontend: groupSchema,
    backend: groupSchema,
  })
  .meta({ title: "Game document" });
export type Game = z.infer<typeof gameSchema>;

/** The graph that each app uses. */
export type GraphSide = "frontend" | "backend";
