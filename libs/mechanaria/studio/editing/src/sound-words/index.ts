// What the sound bank and a sound's panel both say about a sound.
import type { Game } from "../core/index.ts";
import type { SoundUse } from "../sound-uses/index.ts";

export const soundKinds = {
  music: "Music",
  ambience: "Ambience",
  effect: "Effect",
} as const satisfies Record<Game["sounds"][string]["kind"], string>;

/** A length as in 1:32, and as in 0:00.3 when it is under a second. */
export function lengthOf(seconds: number): string {
  if (seconds === 0) return "0:00";
  const tenths = Math.round(seconds * 10);
  // One too short for a tenth still has a length.
  if (tenths < 10) return `0:00.${Math.max(tenths, 1)}`;
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/** A use by its name, as in `Reels · Stop sound`. */
export function useName({ by, title, part }: SoundUse): string {
  if (by === "scene") return `${title} · while on stage`;
  return part === undefined ? title : `${title} · ${part}`;
}

export const userKinds = {
  module: "Module",
  orchestration: "Orchestration",
  scene: "Scene",
  field: "Model field",
} as const satisfies Record<SoundUse["by"], string>;
