import type { LiveEffect, ParticleRecipe } from "./effect.js";
import { frameIndex } from "./frames-sample.js";
import type { PlacedAt } from "./place.js";

export type Particle = {
  id: number;
  x: number;
  y: number;
  edge?: number;
  angle: number;
  size: number;
  opacity: number;
  color: number;
  frame: number;
};

type Sheen = Extract<LiveEffect["recipe"], { kind: "sheen" }>;
export type EffectMoment = {
  kind: "effect";
  place: PlacedAt;
  recipe:
    | {
        kind: "particles";
        sprite: ParticleRecipe["sprite"];
        edge?: "top" | "bottom";
        particles: Particle[];
      }
    | (Omit<Sheen, "period"> & { progress: number })
    | Extract<LiveEffect["recipe"], { kind: "glow" }>;
};

function mix(a: number, b: number, t: number): number {
  return a === b ? a : a * (1 - t) + b * t;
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
    Math.imul(channel + 1, 0xc2b2ae35);
  bits = Math.imul(bits ^ (bits >>> 16), 0x7feb352d);
  bits = Math.imul(bits ^ (bits >>> 15), 0x846ca68b);
  return ((bits ^ (bits >>> 16)) >>> 0) / 2 ** 32;
}

function particlesAt(
  recipe: ParticleRecipe,
  time: number,
  seed: number,
  strength: number,
): Particle[] {
  const {
    emission,
    life,
    speed,
    spin,
    angle,
    drag,
    gravity,
    sprite,
    edge,
    sway,
  } = recipe;
  const stream = emission.kind === "stream";
  const rate = stream ? emission.rate : 0;
  const end = stream ? Math.min(time, emission.duration ?? time) : time;
  const last = stream
    ? Math.floor((end * rate) / 1000) + 1
    : emission.count - 1;
  if (!Number.isSafeInteger(last))
    throw new RangeError("Particle index exceeds safe integer precision");
  const first = stream
    ? Math.max(0, Math.floor(((time - life[1]) * rate) / 1000) - 1)
    : 0;
  const [width, height] = recipe.spread ?? [0, 0];
  const result: Particle[] = [];
  for (let id = first; id <= last; id += 1) {
    const birth = stream
      ? (id * 1000) / emission.rate
      : random(seed, id, 0) * (emission.duration ?? 0);
    if (birth > time) {
      if (stream) break;
      continue;
    }
    if (stream && birth >= (emission.duration ?? Infinity)) break;
    const age = time - birth;
    const between = ([a, b]: [number, number], channel: number) =>
      mix(a, b, random(seed, id, channel));
    const lifetime = between(life, 1);
    // At the cap an old particle can expire at exactly the next birth.
    const expired =
      stream && id > 0
        ? time >= (id * 1000 + lifetime * rate) / rate
        : age >= lifetime;
    if (age > 0 && expired) continue;
    const t = Math.min(1, age / lifetime);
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
    const span = random(seed, id, 4) - 0.5;
    const swayX = sway
      ? sway[0] * Math.sin((age / sway[1] + random(seed, id, 7)) * Math.PI * 2)
      : 0;
    const particle: Particle = {
      id,
      x:
        (edge ? 0 : span * width) +
        velocity * Math.cos(direction) * travel +
        swayX,
      y:
        (edge ? 0 : (random(seed, id, 5) - 0.5) * height) +
        velocity * Math.sin(direction) * travel +
        gravity * fall,
      angle: between(spin, 6) * seconds,
      size: ramp(recipe.size, t),
      opacity: ramp(recipe.opacity, t) * strength,
      color: ramp(recipe.color, t, mixColor),
      frame: sprite.kind === "frames" ? frameIndex(sprite, age, true) : 0,
    };
    if (edge) particle.edge = span;
    result.push(particle);
  }
  return result;
}

export function effectAt(
  clip: LiveEffect & { place: PlacedAt },
  time: number,
  seed: number,
  strength = 1,
): EffectMoment | undefined {
  const { length, place, recipe } = clip;
  if (time < 0 || (length !== null && time >= length) || strength <= 0)
    return undefined;
  if (recipe.kind === "glow")
    return {
      kind: "effect",
      place,
      recipe: { ...recipe, opacity: recipe.opacity * strength },
    };
  if (recipe.kind === "sheen") {
    const { period, ...shader } = recipe;
    return {
      kind: "effect",
      place,
      recipe: {
        ...shader,
        opacity: shader.opacity * strength,
        progress: (time % period) / period,
      },
    };
  }
  const out: Extract<EffectMoment["recipe"], { kind: "particles" }> = {
    kind: "particles",
    sprite: recipe.sprite,
    particles: particlesAt(recipe, time, seed, strength),
  };
  if (recipe.edge) out.edge = recipe.edge;
  return {
    kind: "effect",
    place,
    recipe: out,
  };
}
