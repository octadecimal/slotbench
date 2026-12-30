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
// Normalized times keep keys fixed when the clip is retimed.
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
const pictureKey = z.strictObject({
  at: fraction,
  picture: Id.nullable(),
});
const pictureKeys = z
  .array(pictureKey)
  .min(1)
  .refine(
    (frames) =>
      frames.every(
        ({ at }, index) => index === 0 || at >= frames[index - 1]!.at,
      ),
    "Expected non-decreasing picture change times",
  );
const loop = z
  .strictObject({ start: z.number().nonnegative(), end: z.number().positive() })
  .refine(({ start, end }) => start < end, "Loop must end after it starts");

export const Movement = z.strictObject({
  kind: z.literal("movement"),
  id: Id,
  name: z.string().trim().min(1),
  target: RigTarget,
  length: z.number().positive(), // milliseconds before the final hold
  strength: z.number().min(0).max(2),
  hold: z.number().nonnegative(),
  easing: z.enum(["even", "soft", "snappy", "bouncy"]),
  loop: loop.optional(),
  whole: keys.optional(),
  bones: z.array(z.strictObject({ boneId: Id, keys })),
  pictures: z
    .array(z.strictObject({ partId: Id, keys: pictureKeys }))
    .optional(),
  keepPictures: z.boolean().optional(),
});
export type Movement = z.infer<typeof Movement>;

export { mixPose, rest, sampleMovement } from "./movement-sample.js";
