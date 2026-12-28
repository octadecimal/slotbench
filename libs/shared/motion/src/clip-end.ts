import type { Clip } from "./clip.js";

/** Duration in milliseconds, or Infinity for a clip that needs to be stopped. */
export function clipEnd(clip: Clip): number {
  if (clip.kind !== "movement") return clip.length ?? Infinity;
  const duration = clip.length + clip.hold;
  return clip.loop && clip.loop.start < Math.min(clip.loop.end, duration)
    ? Infinity
    : duration;
}
