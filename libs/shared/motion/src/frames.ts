import { Id } from "@slotbench/scene";
import { z } from "zod";
import { Place } from "./place.js";

export const Frames = z.strictObject({
  kind: z.literal("frames"),
  id: Id,
  name: z.string().trim().min(1),
  place: Place,
  length: z.number().positive(),
  sheet: Id,
  count: z.int().positive(),
  fps: z.number().positive(),
  repeat: z.boolean(),
});
export type Frames = z.infer<typeof Frames>;

export type FramesMoment = {
  kind: "frames";
  place: Place;
  sheet: string;
  count: number;
  frame: number;
};

export function frameIndex(
  { fps, count, repeat }: Frames,
  time: number,
  speed = 1,
): number {
  const elapsed = (time / 1000) * fps * speed;
  return repeat
    ? Math.floor(elapsed % count)
    : Math.min(count - 1, Math.floor(elapsed));
}

export function framesAt(clip: Frames, time: number): FramesMoment | undefined {
  const { place, sheet, count, fps, repeat, length } = clip;
  if (time < 0 || time >= length || (!repeat && (time / 1000) * fps >= count)) {
    return undefined;
  }
  return { kind: "frames", place, sheet, count, frame: frameIndex(clip, time) };
}
