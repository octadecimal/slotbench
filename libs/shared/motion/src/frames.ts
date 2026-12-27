import { Id } from "@slotbench/scene";
import { z } from "zod";
import { maxDuration, maxFps, maxSheetFrames } from "./limits.js";
import { Place, type PlacedAt } from "./place.js";

export const sheetFields = {
  sheet: Id,
  count: z.int().positive().max(maxSheetFrames),
  columns: z.int().positive(), // pictures per row, in row-major order
  fps: z.number().positive().max(maxFps), // frames per second
};

export function columnsFit({
  columns,
  count,
}: {
  columns: number;
  count: number;
}): boolean {
  return columns <= count;
}

export const Frames = z
  .strictObject({
    kind: z.literal("frames"),
    id: Id,
    name: z.string().trim().min(1),
    place: Place,
    length: z.number().positive().max(maxDuration), // milliseconds
    ...sheetFields,
    repeat: z.boolean(),
  })
  .refine(columnsFit, {
    path: ["columns"],
    message: "Columns must not exceed frame count",
  });
export type Frames = z.infer<typeof Frames>;

export type FramesMoment = {
  kind: "frames";
  place: PlacedAt;
  sheet: string;
  count: number;
  columns: number;
  frame: number;
};

export function frameIndex(
  { fps, count }: { fps: number; count: number },
  time: number,
  repeat: boolean,
): number {
  const frame = Math.floor((time * fps) / 1000);
  return repeat ? frame % count : frame;
}

export function framesAt(
  clip: Frames & { place: PlacedAt },
  time: number,
): FramesMoment | undefined {
  const { place, sheet, count, columns, repeat, length } = clip;
  if (time < 0 || time >= length) return undefined;
  const frame = frameIndex(clip, time, repeat);
  return frame < count
    ? { kind: "frames", place, sheet, count, columns, frame }
    : undefined;
}
