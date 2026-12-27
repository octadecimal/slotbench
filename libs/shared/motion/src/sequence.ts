import { Id } from "@slotbench/scene";
import { z } from "zod";
import type { Clip } from "./clip.js";
import type { MotionDocument } from "./document.js";
import type { MomentOptions, MovementMoment } from "./moment.js";
import { defaultSeed, Place, placeKey, type MissingPosition } from "./place.js";

const block = z.strictObject({
  id: Id,
  clipId: Id,
  start: z.number().nonnegative(),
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
    place: Place,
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

/** Markers crossed in forward playback, in (from, to], in time order. */
export function markersBetween(
  sequence: Sequence,
  from: number,
  to: number,
): Sequence["markers"] {
  return sequence.markers
    .filter(({ at }) => from < at && at <= to)
    .sort((a, b) => a.at - b.at);
}

export type SequenceMoment = {
  kind: "sequence";
  blocks: {
    id: string;
    clipId: string;
    place: Place;
    seed: number;
    moment: MovementMoment | MissingPosition;
  }[];
};

export function sequenceAt(
  motion: MotionDocument,
  sequence: Sequence,
  time: number,
  { position, seed }: MomentOptions,
  play: (
    clip: Extract<Clip, { kind: "movement" }>,
    time: number,
    earlier: MomentOptions["earlier"],
  ) => MovementMoment | undefined,
): SequenceMoment | MissingPosition {
  if (sequence.place.kind === "game" && !position) {
    return { kind: "refused", reason: "missing-position" };
  }
  const result: SequenceMoment = { kind: "sequence", blocks: [] };
  if (time < 0 || time >= sequence.length) return result;

  const clips = new Map<string, Clip | undefined>();
  for (const clip of motion.clips) {
    clips.set(clip.id, clips.has(clip.id) ? undefined : clip);
  }
  const entries = sequence.blocks.flatMap((block) => {
    const clip = clips.get(block.clipId);
    if (!clip || clip.kind !== "movement" || time < block.start) return [];
    const place: Place =
      block.place ??
      (clip.target.kind === "element"
        ? { kind: "element", id: clip.target.id }
        : sequence.place);
    return [{ block, clip, place }];
  });
  for (const [index, { block, clip, place }] of entries.entries()) {
    const elapsed = time - block.start;
    if (elapsed >= block.length) continue;
    const earlier = entries
      .filter(
        (entry, i) =>
          (entry.block.start < block.start ||
            (entry.block.start === block.start && i < index)) &&
          block.start - entry.block.start < entry.block.length &&
          placeKey(entry.place) === placeKey(place),
      )
      .map((entry) => ({
        clip: entry.clip,
        start: entry.block.start - block.start,
      }));
    const blockSeed = seed ?? defaultSeed(clip.id, place, position);
    const moment =
      place.kind === "game" && !position
        ? ({ kind: "refused", reason: "missing-position" } as const)
        : play(clip, elapsed, earlier);
    if (moment) {
      result.blocks.push({
        id: block.id,
        clipId: clip.id,
        place,
        seed: blockSeed,
        moment,
      });
    }
  }
  return result;
}
