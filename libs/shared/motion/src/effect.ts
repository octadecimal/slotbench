import { Id } from "@slotbench/scene";
import { z } from "zod";
import { Place } from "./place.js";

export const particleLimit = 400;
const opacity = z.number().min(0).max(1);
const color = z.int().min(0).max(0xffffff);
const positive = z.number().positive();
const nonnegative = z.number().nonnegative();

function range(value: z.ZodNumber) {
  return z
    .tuple([value, value])
    .refine(([low, high]) => low <= high, "Range must be ordered");
}

function ramp(value: z.ZodNumber | z.ZodInt) {
  return z
    .array(z.tuple([opacity, value]))
    .min(1)
    .refine(
      (keys) => keys.every(([at], i) => i === 0 || at > keys[i - 1]![0]),
      "Ramp times must be strictly increasing",
    );
}

const particles = z
  .strictObject({
    kind: z.literal("particles"),
    emission: z.discriminatedUnion("kind", [
      z.strictObject({
        kind: z.literal("burst"),
        count: z.int().positive().max(particleLimit),
        // Spread the burst over this many milliseconds, or emit it at once.
        duration: nonnegative.optional(),
      }),
      z.strictObject({
        kind: z.literal("stream"),
        rate: positive, // births per second
        duration: positive.optional(), // exclusive emission cutoff in milliseconds
      }),
    ]),
    life: range(positive), // milliseconds
    speed: range(nonnegative), // pixels per second
    angle: range(z.number()), // radians
    drag: nonnegative, // per second
    gravity: z.number(), // pixels per second squared, along +Y
    spin: range(z.number()), // radians per second
    spread: z.tuple([nonnegative, nonnegative]).optional(), // output pixel width and height
    size: ramp(nonnegative),
    opacity: ramp(opacity),
    color: ramp(color),
    sprite: z.discriminatedUnion("kind", [
      z.strictObject({
        kind: z.literal("shape"),
        shape: z.enum(["circle", "star"]),
      }),
      z.strictObject({ kind: z.literal("picture"), pictureId: Id }),
      z.strictObject({
        kind: z.literal("frames"),
        clipId: Id,
        speed: nonnegative.optional(),
      }),
    ]),
  })
  .refine(
    ({ emission, life }) =>
      emission.kind === "burst" ||
      life[1] / (1000 / emission.rate) <= particleLimit,
    {
      path: ["emission"],
      message: "An effect may have at most 400 live particles",
    },
  );
export type ParticleRecipe = z.infer<typeof particles>;

const sheen = z.strictObject({
  kind: z.literal("sheen"),
  angle: z.number(),
  width: positive,
  color,
  opacity,
  period: positive, // milliseconds per sweep
});

const glow = z.strictObject({
  kind: z.literal("glow"),
  color,
  opacity,
  radius: positive, // output pixels
});

export const LiveEffect = z.strictObject({
  kind: z.literal("effect"),
  id: Id,
  name: z.string().trim().min(1),
  place: Place,
  length: positive.nullable(), // null runs indefinitely
  recipe: z.discriminatedUnion("kind", [particles, sheen, glow]),
});
export type LiveEffect = z.infer<typeof LiveEffect>;
