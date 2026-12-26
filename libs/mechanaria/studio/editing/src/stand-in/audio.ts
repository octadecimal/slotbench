import {
  checkSystemDescriptor,
  mustPass,
} from "mechanaria-engine-core/contract";

const sound = { sound: { type: "sound" } };

/** The part of the audio system that a test needs for an orchestration to play. */
export const standInAudio = mustPass(
  "The audio system",
  checkSystemDescriptor({
    name: "audio",
    about: "Plays sounds.",
    triggers: { play: { with: sound, finishes: "ended" } },
    events: { ended: { with: sound } },
    reads: {},
  }),
);
