import { Id } from "@slotbench/scene";
import { z } from "zod";

const reelPosition = {
  column: z.int().nonnegative(),
  row: z.int().nonnegative(),
};

/** Zero-based indices into the scene's reel grid. */
export const ReelPosition = z.strictObject(reelPosition);
export type ReelPosition = z.infer<typeof ReelPosition>;

export const Place = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("screen") }),
  z.strictObject({ kind: z.literal("element"), id: Id }),
  z.strictObject({ kind: z.literal("reel"), ...reelPosition }),
  z.strictObject({ kind: z.literal("game") }),
]);
export type Place = z.infer<typeof Place>;
export type PlacedAt = Exclude<Place, { kind: "game" }>;

export type PlaceBox = {
  x: number;
  y: number;
  width: number;
  height: number;
};

type Refused<Reason extends string> = { kind: "refused"; reason: Reason };
export type MissingPosition = Refused<"missing-position">;
export type ResolvedPlace =
  | { kind: "placed"; box: PlaceBox; elementId?: string }
  | MissingPosition
  | Refused<
      | "missing-element"
      | "no-bounds"
      | "position-out-of-grid"
      | "missing-layout"
      | "missing-look"
    >;

export { isGridPosition, resolvePlace } from "./place-layout.js";
export { defaultSeed, placedAt, placeKey } from "./place-sample.js";
