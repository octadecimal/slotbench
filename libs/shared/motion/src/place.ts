import { Id } from "@slotbench/scene";
import { z } from "zod";

const reelPosition = {
  column: z.int().nonnegative(),
  row: z.int().nonnegative(),
};

export const Place = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("screen") }),
  z.strictObject({ kind: z.literal("element"), id: Id }),
  z.strictObject({ kind: z.literal("reel"), ...reelPosition }),
  z.strictObject({ kind: z.literal("game") }),
]);
export type Place = z.infer<typeof Place>;
