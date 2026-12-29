import { z } from "zod";
import { check, type Checked } from "../contract/index.ts";

export const pageSchema = z
  .strictObject({
    $schema: z.string().optional(),
    schemaVersion: z.literal(1).optional(),
    maxFrameRate: z
      .number()
      .finite()
      .min(30)
      .max(240)
      .optional()
      .describe("Optional frame rate limit for the page, from 30 to 240."),
    maxSharpness: z
      .strictObject({
        phone: z
          .number()
          .finite()
          .min(1)
          .max(3)
          .optional()
          .describe("Sharpness limit for phones and tablets, from 1 to 3."),
        desktop: z
          .number()
          .finite()
          .min(1)
          .max(3)
          .optional()
          .describe("Sharpness limit for computers, from 1 to 3."),
      })
      .optional()
      .describe("Optional sharpness limits per device class."),
  })
  .meta({ title: "Page document" });

export type Page = z.infer<typeof pageSchema>;

/** Checks a `page.json` document against its schema. */
export function checkPage(json: unknown): Checked<Page> {
  return check(pageSchema, json);
}
