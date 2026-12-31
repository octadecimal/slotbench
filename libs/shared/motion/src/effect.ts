import { Id } from "@slotbench/scene";
import { z } from "zod";
import { maxDuration, maxMagnitude } from "./limits.js";
import { columnsFit, sheetFields } from "./frames.js";
import { Place } from "./place.js";

export const particleLimit = 400;

export function streamParticleWindowMs(
  maxLifeMs: number,
  emissionDurationMs?: number,
): number {
  return Math.min(maxLifeMs, emissionDurationMs ?? Infinity);
}

export function peakStreamParticles(
  rate: number,
  maxLifeMs: number,
  emissionDurationMs?: number,
): number {
  return (streamParticleWindowMs(maxLifeMs, emissionDurationMs) * rate) / 1000;
}
const opacity = z.number().min(0).max(1); // fraction
const color = z.int().min(0).max(0xffffff); // packed RGB
const duration = z.number().max(maxDuration);
const nonnegative = z.number().nonnegative().max(maxMagnitude);
const signed = z.number().min(-maxMagnitude).max(maxMagnitude);

function range(value: z.ZodNumber) {
  return z
    .tuple([value, value])
    .refine(([low, high]) => low <= high, "Range must be ordered");
}

function ramp(value: z.ZodNumber | z.ZodInt) {
  // Each key starts with a fraction of the particle's lifetime.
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
        duration: duration.nonnegative().optional(),
      }),
      z.strictObject({
        kind: z.literal("stream"),
        rate: z.number().positive().max(maxMagnitude), // births per second
        duration: duration.positive().optional(), // exclusive emission cutoff in milliseconds
      }),
    ]),
    life: range(duration.positive()), // milliseconds
    speed: range(nonnegative), // pixels per second
    angle: range(signed), // radians
    drag: nonnegative, // per second
    gravity: signed, // pixels per second squared, along +Y
    spin: range(signed), // radians per second
    spread: z.tuple([nonnegative, nonnegative]).optional(), // output pixel width and height
    edge: z.enum(["top", "bottom"]).optional(),
    sway: z.tuple([nonnegative, duration.positive()]).optional(), // [amplitude in px, period in ms]
    size: ramp(nonnegative), // longer side in scene pixels
    opacity: ramp(opacity),
    color: ramp(color),
    sprite: z.discriminatedUnion("kind", [
      z.strictObject({
        kind: z.literal("shape"),
        shape: z.enum(["circle", "star", "coin", "light"]),
      }),
      z.strictObject({ kind: z.literal("picture"), pictureId: Id }),
      z
        .strictObject({ kind: z.literal("frames"), ...sheetFields })
        .refine(columnsFit, {
          path: ["columns"],
          message: "Columns must not exceed frame count",
        }),
    ]),
  })
  .refine(
    ({ emission, life }) =>
      emission.kind === "burst" ||
      peakStreamParticles(emission.rate, life[1], emission.duration) <=
        particleLimit,
    {
      path: ["emission"],
      message: "An effect may have at most 400 live particles",
    },
  );
export type ParticleRecipe = z.infer<typeof particles>;

const sheen = z.strictObject({
  kind: z.literal("sheen"),
  angle: signed, // radians
  width: z.number().positive().max(1), // fraction of the sweep's travel
  color,
  opacity,
  period: duration.positive(), // milliseconds per sweep
});

const glow = z.strictObject({
  kind: z.literal("glow"),
  color,
  opacity,
  radius: nonnegative.positive(), // output pixels
});

export const LiveEffect = z.strictObject({
  kind: z.literal("effect"),
  id: Id,
  name: z.string().trim().min(1),
  place: Place,
  length: duration.positive().nullable(), // milliseconds, or null to run indefinitely
  recipe: z.discriminatedUnion("kind", [particles, sheen, glow]),
});
export type LiveEffect = z.infer<typeof LiveEffect>;
