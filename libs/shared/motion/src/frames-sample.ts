import type { Frames, FramesMoment } from "./frames.js";
import type { PlacedAt } from "./place.js";

export function frameIndex(
  { fps, count }: { fps: number; count: number },
  time: number,
  repeat: boolean,
): number {
  const frame = Math.floor((time * fps) / 1000);
  return repeat ? frame % count : frame;
}

export function framesAt(
  clip: Frames & { place: PlacedAt },
  time: number,
): FramesMoment | undefined {
  const { place, sheet, count, columns, repeat, length } = clip;
  if (time < 0 || time >= length) return undefined;
  const frame = frameIndex(clip, time, repeat);
  return frame < count
    ? { kind: "frames", place, sheet, count, columns, frame }
    : undefined;
}
