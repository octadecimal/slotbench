import type { Clip } from "./clip.js";
import {
  particleLimit,
  type LiveEffect,
  type ParticleRecipe,
} from "./effect.js";
import { frameIndex, type Frames } from "./frames.js";
import type { Place } from "./place.js";

export type Particle = {
  id: number;
  x: number;
  y: number;
  angle: number;
  size: number;
  opacity: number;
  color: number;
  frame: number;
};

type ParticleSprite =
  | Exclude<ParticleRecipe["sprite"], { kind: "frames" }>
  | { kind: "frames"; sheet: string; count: number };

type Sheen = Extract<LiveEffect["recipe"], { kind: "sheen" }>;
export type EffectMoment = {
  kind: "effect";
  place: Place;
  recipe:
    | { kind: "particles"; sprite: ParticleSprite; particles: Particle[] }
    | (Omit<Sheen, "period"> & { progress: number })
    | Extract<LiveEffect["recipe"], { kind: "glow" }>;
};

export function particleFrames(
  clips: readonly Clip[],
  id: string,
): Frames | undefined {
  const matches = clips.filter((clip) => clip.id === id);
  const clip = matches[0];
  return matches.length === 1 && clip?.kind === "frames" ? clip : undefined;
}

function mix(a: number, b: number, t: number): number {
  return a * (1 - t) + b * t;
}

function mixColor(a: number, b: number, t: number): number {
  const channel = (shift: number) =>
    Math.round(mix((a >>> shift) & 255, (b >>> shift) & 255, t)) << shift;
  return channel(16) | channel(8) | channel(0);
}

function ramp(keys: [number, number][], t: number, interpolate = mix): number {
  const right = keys.findIndex(([at]) => at >= t);
  if (right < 0) return keys[keys.length - 1]![1];
  const [end, b] = keys[right]!;
  const previous = keys[right - 1];
  return previous
    ? interpolate(previous[1], b, (t - previous[0]) / (end - previous[0]))
    : b;
}

function random(seed: number, index: number, channel: number): number {
  // Keep high index bits so long-running streams don't repeat at 2^32 births.
  let bits =
    seed ^
    Math.imul(index, 0x9e3779b1) ^
    Math.imul(Math.floor(index / 2 ** 32), 0x85ebca6b) ^
    Math.imul(channel, 0xc2b2ae35);
  bits = Math.imul(bits ^ (bits >>> 16), 0x7feb352d);
  bits = Math.imul(bits ^ (bits >>> 15), 0x846ca68b);
  return ((bits ^ (bits >>> 16)) >>> 0) / 2 ** 32;
}

function particlesAt(
  recipe: ParticleRecipe,
  time: number,
  seed: number,
  frames?: Frames,
): Particle[] {
  const { emission, life, speed, spin, angle, drag, gravity, sprite } = recipe;
  const interval = emission.kind === "stream" ? 1000 / emission.rate : 0;
  const end =
    emission.kind === "stream"
      ? Math.min(time, emission.duration ?? time)
      : time;
  const last =
    emission.kind === "burst" ? emission.count - 1 : Math.floor(end / interval);
  if (!Number.isSafeInteger(last))
    throw new RangeError("Particle index exceeds safe integer precision");
  const first =
    emission.kind === "burst"
      ? 0
      : Math.max(
          0,
          last - particleLimit + 1,
          Math.floor((time - life[1]) / interval),
        );
  const [width, height] = recipe.spread ?? [0, 0];
  const result: Particle[] = [];
  for (let id = first; id <= last; id += 1) {
    const birth =
      emission.kind === "burst"
        ? random(seed, id, 0) * (emission.duration ?? 0)
        : id === 0
          ? 0
          : id * interval;
    if (emission.kind === "stream" && birth >= (emission.duration ?? Infinity))
      break;
    const age = time - birth;
    const between = ([a, b]: [number, number], channel: number) =>
      mix(a, b, random(seed, id, channel));
    const lifetime = between(life, 1);
    if (age < 0 || age >= lifetime) continue;
    const t = age / lifetime;
    const seconds = age / 1000;
    const friction = drag * seconds;
    // The series preserves the acceleration term when the drag is near zero.
    const travel =
      friction < 1e-5
        ? seconds * (1 - friction / 2)
        : -Math.expm1(-friction) / drag;
    const fall =
      friction < 1e-5
        ? seconds ** 2 * (0.5 - friction / 6)
        : (seconds - travel) / drag;
    const velocity = between(speed, 2);
    const direction = between(angle, 3);
    result.push({
      id,
      x:
        (random(seed, id, 4) - 0.5) * width +
        velocity * Math.cos(direction) * travel,
      y:
        (random(seed, id, 5) - 0.5) * height +
        velocity * Math.sin(direction) * travel +
        gravity * fall,
      angle: between(spin, 6) * seconds,
      size: ramp(recipe.size, t),
      opacity: ramp(recipe.opacity, t),
      color: ramp(recipe.color, t, mixColor),
      frame:
        frames && sprite.kind === "frames"
          ? frameIndex(frames, age, sprite.speed)
          : 0,
    });
  }
  return result;
}

export function effectAt(
  clips: readonly Clip[],
  clip: LiveEffect,
  time: number,
  seed: number,
): EffectMoment | undefined {
  const { length, place, recipe } = clip;
  if (time < 0 || (length !== null && time >= length)) return undefined;
  if (recipe.kind === "glow") return { kind: "effect", place, recipe };
  if (recipe.kind === "sheen") {
    const { period, ...shader } = recipe;
    return {
      kind: "effect",
      place,
      recipe: { ...shader, progress: (time % period) / period },
    };
  }
  const source = recipe.sprite;
  let frames: Frames | undefined;
  let sprite: ParticleSprite;
  if (source.kind === "frames") {
    frames = particleFrames(clips, source.clipId);
    if (!frames) return undefined;
    sprite = { kind: "frames", sheet: frames.sheet, count: frames.count };
  } else {
    sprite = source;
  }
  return {
    kind: "effect",
    place,
    recipe: {
      kind: "particles",
      sprite,
      particles: particlesAt(recipe, time, seed, frames),
    },
  };
}
