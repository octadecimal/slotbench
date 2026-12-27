import { Id } from "@slotbench/scene";
import { z } from "zod";
import type { Clip } from "./clip.js";
import { maxDuration } from "./limits.js";
import type { LeafMoment } from "./moment.js";
import { Place, type PlacedAt, type ReelPosition } from "./place.js";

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
  latestStart = Infinity,
) {
  const entries: {
    id: string;
    clip: LeafClip;
    place: Place;
    start: number;
    end: number;
  }[] = [];
  for (const block of sequence.blocks) {
    const clip = clips.get(block.clipId);
    const start = origin + block.start;
    if (
      !clip ||
      clip.kind === "sequence" ||
      block.start >= sequence.length ||
      start > latestStart
    )
      continue;
    const place = blockPlace(clip, block.place);
    if (!place) continue;
    if (place.kind === "game" && !position) return undefined;
    entries.push({
      id: block.id,
      clip,
      place,
      start,
      end: origin + Math.min(block.start + block.length, sequence.length),
    });
  }
  return entries;
}
