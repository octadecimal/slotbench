import { Id } from "@slotbench/scene";
import { z } from "zod";
import { maxDuration } from "./limits.js";
import { Place } from "./place.js";

const block = z.strictObject({
  id: Id,
  clipId: Id,
  start: z.number().nonnegative().max(maxDuration), // milliseconds from sequence start
  // Milliseconds on the clip's own clock, capped in playback by the sequence end.
  length: z.number().positive().max(maxDuration),
  place: Place.optional(),
});

const marker = z.strictObject({
  name: z.string().trim().min(1),
  at: z.number().nonnegative().max(maxDuration), // milliseconds from sequence start
});

export const Sequence = z
  .strictObject({
    kind: z.literal("sequence"),
    id: Id,
    name: z.string().trim().min(1),
    length: z.number().positive().max(maxDuration), // milliseconds
    blocks: z
      .array(block)
      .refine(
        (blocks) => new Set(blocks.map(({ id }) => id)).size === blocks.length,
        "Expected distinct block IDs",
      ),
    markers: z.array(marker),
  })
  .refine(({ length, markers }) => markers.every(({ at }) => at <= length), {
    path: ["markers"],
    message: "A marker cannot follow the sequence end",
  });
export type Sequence = z.infer<typeof Sequence>;

/** Markers in (from, to], in time order. Start below zero to include a marker at zero. */
export function markersBetween(
  sequence: Sequence,
  from: number,
  to: number,
): Sequence["markers"] {
  return sequence.markers
    .filter(({ at }) => from < at && at <= to)
    .sort((a, b) => a.at - b.at);
}

export {
  blockPlace,
  sequenceEntries,
  type LeafClip,
  type SequenceMoment,
} from "./sequence-sample.js";
