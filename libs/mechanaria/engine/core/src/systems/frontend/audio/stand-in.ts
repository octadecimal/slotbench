import type { Clock } from "../../clock/index.ts";
import { createStandInStage } from "../stage/index.ts";
import {
  runAudio,
  type AudioParts,
  type AudioRun,
  type SceneSounds,
  type SoundBank,
  type Take,
} from "./run-audio.ts";

/** An audio system for tests, which makes no sound and remembers everything. */
export interface StandInAudio extends AudioRun {
  /** The ids of all that has started so far. */
  readonly started: () => readonly string[];
  /** What each of them was like, in the same order. */
  readonly takes: () => readonly Take[];
}

/** It may make a sound from the start. A sound that does not loop takes a second. */
export function createStandInAudio(
  clock: Clock,
  bank: SoundBank,
  {
    scenes = {},
    stage = createStandInStage(clock, {}),
    missing = [],
    variants = {},
    random,
    wanted,
  }: {
    readonly scenes?: SceneSounds;
    readonly stage?: AudioParts["stage"];
    /** The sounds that have no file. */
    readonly missing?: readonly string[];
    /** How many variants a sound has, where more than one. */
    readonly variants?: Readonly<Record<string, number>>;
    readonly random?: () => number;
    readonly wanted?: () => void;
  } = {},
): StandInAudio {
  const started: string[] = [];
  const takes: Take[] = [];
  const run = runAudio({
    bank,
    scenes,
    stage,
    variants: (id) => variants[id] ?? 1,
    ...(random && { random }),
    ...(wanted && { wanted }),
    play(id, take, ended) {
      if (missing.includes(id)) return undefined;
      started.push(id);
      takes.push(take);
      return { stop: take.loops ? () => {} : clock.after(1000, ended) };
    },
  });
  run.allow(true);
  return { ...run, started: () => started, takes: () => takes };
}
