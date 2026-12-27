import { Id } from "@slotbench/scene";
import { z } from "zod";
import type { Clip } from "./clip.js";
import type { LeafMoment } from "./moment.js";
import { Place, type PlacedAt, type ReelPosition } from "./place.js";

const block = z.strictObject({
  id: Id,
  clipId: Id,
  start: z.number().nonnegative(),
  // A block cuts or prolongs playback on the clip's own clock, up to the sequence end.
  length: z.number().positive(),
  place: Place.optional(),
});

const marker = z.strictObject({
  name: z.string().trim().min(1),
  at: z.number().nonnegative(),
});

export const Sequence = z
  .strictObject({
    kind: z.literal("sequence"),
    id: Id,
    name: z.string().trim().min(1),
    length: z.number().positive(),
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

export type LeafClip = Exclude<Clip, Sequence>;
export type SequenceMoment = {
  kind: "sequence";
  blocks: { id: string; clipId: string; place: PlacedAt; moment: LeafMoment }[];
};

export function blockPlace(clip: LeafClip, place?: Place): Place | undefined {
  if (clip.kind !== "movement") return place ?? clip.place;
  if (clip.target.kind === "element")
    return { kind: "element", id: clip.target.id };
  return place?.kind === "reel" || place?.kind === "game" ? place : undefined;
}

export function sequenceEntries(
  clips: ReadonlyMap<string, Clip | undefined>,
  sequence: Sequence,
  origin: number,
  position?: ReelPosition,
) {
  if (
    !position &&
    sequence.blocks.some(({ clipId, place }) => {
      const clip = clips.get(clipId);
      return (
        place?.kind === "game" ||
        (clip &&
          clip.kind !== "sequence" &&
          blockPlace(clip, place)?.kind === "game")
      );
    })
  )
    return undefined;

  return sequence.blocks.flatMap((block) => {
    const clip = clips.get(block.clipId);
    if (!clip || clip.kind === "sequence" || block.start >= sequence.length)
      return [];
    const place = blockPlace(clip, block.place);
    if (!place) return [];
    return [
      {
        id: block.id,
        clip,
        place,
        start: origin + block.start,
        end: origin + Math.min(block.start + block.length, sequence.length),
      },
    ];
  });
}
