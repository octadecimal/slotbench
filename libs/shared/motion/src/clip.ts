import { z } from "zod";
import { LiveEffect } from "./effect.js";
import { Frames } from "./frames.js";
import { Movement } from "./movement.js";
import { Sequence } from "./sequence.js";

export const Clip = z.discriminatedUnion("kind", [
  Movement,
  LiveEffect,
  Frames,
  Sequence,
]);
export type Clip = z.infer<typeof Clip>;
