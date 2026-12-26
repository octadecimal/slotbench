import {
  openStandIn,
  standInAudio,
  standInGame,
  standInWorld,
  type StandInOptions,
} from "mechanaria-studio-editing/stand-in";

/**
 * A game whose bank has a sound of each sort: used by a module, a scene and an
 * orchestration, looping, used by nobody, and without a file. The stand-in has a file for
 * the sounds of its own game only.
 */
export const bankGame = {
  ...standInGame,
  sounds: {
    ...standInGame.sounds,
    ping: { title: "Ping", kind: "effect", loops: true, placeholder: true },
    theme: { title: "Table music", kind: "music", loops: true },
  },
  scenes: { main: { revision: "1", plays: ["ping"] } },
  frontend: {
    ...standInGame.frontend,
    orchestrations: {
      ...standInGame.frontend.orchestrations,
      started: {
        title: "Round started",
        on: { round: "round-started" },
        do: [
          {
            block: "call",
            target: "audio",
            trigger: "play",
            with: { sound: { value: "ping" } },
          },
        ],
      },
    },
  },
} as const;

export function openBank(options: StandInOptions = {}) {
  return openStandIn({
    document: bankGame,
    world: { ...standInWorld, systems: [standInAudio] },
    ...options,
  });
}
