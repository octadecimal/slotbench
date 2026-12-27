import { z } from "zod";
import { Movement } from "./movement.js";

export const Clip = z.discriminatedUnion("kind", [Movement]);
export type Clip = z.infer<typeof Clip>;
