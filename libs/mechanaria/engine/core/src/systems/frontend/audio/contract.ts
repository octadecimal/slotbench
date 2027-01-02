import {
  systemDescriptorSchema,
  type ReferenceTarget,
  type SystemContract,
} from "../../../contract/index.ts";

/** A sound of the game's sound bank, in the hands of the one who asked for it. */
export interface Sound {
  /**
   * Plays it from its start, beside what it already plays. A sound that loops goes on
   * until `stop`, and playing it again meanwhile changes nothing.
   *
   * A sound with variants takes one by chance, never the one that it has just played.
   * Where a variant has a file for each place, such as each reel, `place` names it.
   *
   * `level` makes this one playing softer than the bank's volume. It is from 0 to 1.
   */
  play(place?: number, level?: number): void;
  /** Ends all that this one started, and nothing that another did. */
  stop(): void;
}

/** The audio system as a module sees it. */
export interface Audio {
  /**
   * The sound that a reference names. Undefined when the reference is not set, and the
   * module skips it. A module stops its sounds when it is snapped.
   */
  sound(reference: ReferenceTarget): Sound;
  sound(reference: ReferenceTarget | undefined): Sound | undefined;
}

const sound = { sound: { type: "sound" } } as const;

/**
 * Whoever starts a sound is the one who ends it: a module, an orchestration with these
 * triggers, or the scenes on stage. So a snap ends what the triggers started and no more.
 */
export const audio: SystemContract<Audio> = {
  descriptor: systemDescriptorSchema.parse({
    name: "audio",
    about: "Plays sounds from the sound bank.",
    triggers: {
      play: {
        about:
          "Finishes when the sound ends. One that loops ends when it is stopped.",
        with: sound,
        finishes: "ended",
      },
      stop: {
        about: "Ends a sound that orchestrations started.",
        with: sound,
        finishes: "stopped",
      },
    },
    events: { ended: { with: sound }, stopped: { with: sound } },
    reads: {
      isPlaying: {
        about: "Whether it can be heard now, whoever started it.",
        with: sound,
        gives: "boolean",
      },
    },
  }),
};
