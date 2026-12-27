import { Id } from "@slotbench/scene";
import { z } from "zod";
import { RigTarget } from "./rig.js";

// Translation in output pixels, rotation in radians, then X and Y scale.
const pose = z.tuple([
  z.number(),
  z.number(),
  z.number(),
  z.number(),
  z.number(),
]);
export type Pose = z.infer<typeof pose>;
const fraction = z.number().min(0).max(1);
// Normalized times keep keys and loop points fixed when the clip is retimed.
const keyframe = z.strictObject({ at: fraction, pose });
const keys = z
  .array(keyframe)
  .min(1)
  .refine(
    (frames) =>
      frames.every(
        ({ at }, index) => index === 0 || at > frames[index - 1]!.at,
      ),
    "Expected strictly increasing keyframe times",
  );
const loop = z
  .strictObject({ start: fraction, end: fraction })
  .refine(({ start, end }) => start < end, "Loop must end after it starts");

export const Movement = z
  .strictObject({
    kind: z.literal("movement"),
    id: Id,
    name: z
      .string()
      .refine((name) => name.trim().length > 0, "Expected a clip name"),
    target: RigTarget,
    length: z.number().positive(), // milliseconds, including the final hold
    strength: z.number().nonnegative(),
    hold: z.number().nonnegative(),
    easing: z.enum(["linear", "smoothstep"]),
    loop: loop.optional(),
    whole: keys.optional(),
    bones: z.array(z.strictObject({ boneId: Id, keys })),
  })
  .refine(({ hold, length }) => hold < length, {
    path: ["hold"],
    message: "Hold must be shorter than the movement",
  });
export type Movement = z.infer<typeof Movement>;

export const rest: Pose = [0, 0, 0, 1, 1];

export function mixPose(a: Pose, b: Pose, fraction: number): Pose {
  const mix = (start: number, end: number) =>
    start * (1 - fraction) + end * fraction;
  return [
    mix(a[0], b[0]),
    mix(a[1], b[1]),
    mix(a[2], b[2]),
    mix(a[3], b[3]),
    mix(a[4], b[4]),
  ];
}

function keyTime({ length, hold, loop }: Movement, time: number): number {
  const active = length - hold;
  if (loop) {
    const start = active * loop.start;
    const end = loop.end === 1 ? length : active * loop.end;
    if (time >= end && end > start) {
      time = start + ((time - end) % (end - start));
    }
  }
  return Math.min(1, Math.max(0, time / active));
}

function sample(
  frames: z.infer<typeof keys>,
  time: number,
  easing: Movement["easing"],
): Pose {
  const right = frames.findIndex(({ at }) => at >= time);
  if (right < 0) return frames[frames.length - 1]!.pose;
  const next = frames[right]!;
  const previous = frames[right - 1];
  if (!previous || time === next.at) return next.pose;
  const t = (time - previous.at) / (next.at - previous.at);
  return mixPose(
    previous.pose,
    next.pose,
    easing === "smoothstep" ? t * t * (3 - 2 * t) : t,
  );
}

export function sampleMovement(movement: Movement, time: number) {
  const at = keyTime(movement, time);
  const sampled = (frames: z.infer<typeof keys>) =>
    mixPose(rest, sample(frames, at, movement.easing), movement.strength);
  return {
    whole: movement.whole ? sampled(movement.whole) : rest,
    bones: new Map(
      movement.bones.map(({ boneId, keys }) => [boneId, sampled(keys)]),
    ),
  };
}
