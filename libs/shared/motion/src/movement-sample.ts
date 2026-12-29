import type { Movement, Pose } from "./movement.js";

export const rest: Pose = [0, 0, 0, 1, 1];

export function mixPose(a: Pose, b: Pose, fraction: number): Pose {
  const mix = (start: number, end: number) =>
    start * (1 - fraction) + end * fraction;
  return [
    mix(a[0], b[0]),
    mix(a[1], b[1]),
    mix(a[2], b[2]),
    mix(a[3], b[3]),
    mix(a[4], b[4]),
  ];
}

const soft = (t: number) => t * t * (3 - 2 * t);
const easing = {
  even: (t: number) => t,
  soft,
  snappy: (t: number) => 1 - (1 - t) ** 2.4,
  bouncy: (t: number) =>
    Math.min(1, Math.max(0, t + Math.sin(t * Math.PI * 4) * 0.07 * (1 - t))),
} satisfies Record<Movement["easing"], (t: number) => number>;

function keyTime({ length, hold, loop }: Movement, time: number): number {
  if (loop) {
    const { start } = loop;
    const end = Math.min(loop.end, length + hold);
    // A shortened timeline with no room for the loop plays through once.
    if (time >= end && end > start) {
      time = start + ((time - end) % (end - start));
    }
  }
  return Math.min(1, time / length);
}

function sample(frames: NonNullable<Movement["whole"]>, time: number): Pose {
  const right = frames.findIndex(({ at }) => at >= time);
  if (right < 0) return frames[frames.length - 1]!.pose;
  const next = frames[right]!;
  const previous = frames[right - 1];
  if (!previous || time === next.at) return next.pose;
  const t = (time - previous.at) / (next.at - previous.at);
  return mixPose(previous.pose, next.pose, soft(t));
}

export function sampleMovement(movement: Movement, time: number, scale = 1) {
  const raw = keyTime(movement, time);
  const at = easing[movement.easing](raw);
  const strength = movement.strength * scale;
  const sampled = (frames: NonNullable<Movement["whole"]>) =>
    mixPose(rest, sample(frames, at), strength);
  const pictures =
    strength > 0 && movement.pictures
      ? new Map(
          movement.pictures.map(({ partId, keys }) => {
            let pic: string | undefined;
            for (const { at: keyAt, picture } of keys) {
              if (keyAt <= raw) pic = picture ?? undefined;
            }
            return [partId, pic];
          }),
        )
      : undefined;
  return {
    whole: movement.whole ? sampled(movement.whole) : rest,
    bones: new Map(
      movement.bones.map(({ boneId, keys }) => [boneId, sampled(keys)]),
    ),
    pictures,
  };
}
