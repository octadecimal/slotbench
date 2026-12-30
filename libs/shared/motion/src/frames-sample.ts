import type { Frames, FramesMoment } from "./frames.js";
import type { PlaceBox, PlacedAt } from "./place.js";

export function fitFrameBox(place: PlaceBox, w: number, h: number): PlaceBox {
  const s = Math.min(place.width / w, place.height / h);
  const width = w * s;
  const height = h * s;
  return {
    x: place.x + (place.width - width) / 2,
    y: place.y + (place.height - height) / 2,
    width,
    height,
  };
}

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
