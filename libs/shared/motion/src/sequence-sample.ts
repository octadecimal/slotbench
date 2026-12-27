import type { Clip } from "./clip.js";
import type { LeafMoment } from "./moment.js";
import type { Place, PlacedAt, ReelPosition } from "./place.js";
import type { Sequence } from "./sequence.js";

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
  end = Infinity,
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
      start >= end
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
      end: Math.min(
        end,
        origin + Math.min(block.start + block.length, sequence.length),
      ),
    });
  }
  return entries;
}
