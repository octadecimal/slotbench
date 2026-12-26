// Orchestrations with every kind of block and of start: values that are fixed and from a
// path, blocks four deep, a group's own trigger and a replaced orchestration.
import {
  createRunning,
  defineGroup,
  defineModule,
  type Json,
} from "mechanaria-engine-core/contract";
import type { World } from "mechanaria-engine-core/document";
import { standInGame, standInWorld } from "./game.ts";

const version = "1.0.0";

const drum = defineModule(
  {
    name: "stand-in-drum",
    version,
    title: "Drum",
    about: "Turns and stops.",
    settings: {},
    references: {},
    triggers: {
      spin: {
        with: {
          speed: { type: "number" },
          bet: { type: "money" },
          word: { type: "text" },
        },
        finishes: "spun",
      },
      stop: { finishes: "stopped" },
    },
    events: { spun: {}, stopped: {}, pressed: {} },
  },
  (_context, published) =>
    createRunning(published, () => ({
      triggers: { spin: () => {}, stop: () => {} },
    })),
);

const stopDrum = { block: "call", target: "drum", trigger: "stop" } as const;

const show = defineGroup({
  name: "stand-in-show",
  version,
  title: "Show",
  about: "A drum that answers for itself.",
  children: { drum: { library: "stand-in-drum", version } },
  triggers: { clear: { with: {}, finishes: "cleared" } },
  orchestrations: {
    clearAll: {
      title: "Clear everything",
      on: { trigger: "clear" },
      do: [stopDrum],
    },
    settle: {
      title: "Settle the drum",
      on: { target: "drum", event: "spun" },
      do: [stopDrum],
    },
  },
});

export const orchestrationsWorld: World = {
  ...standInWorld,
  libraries: [...standInWorld.libraries, drum, show],
};

export const orchestrationsGame = {
  ...standInGame,
  frontend: {
    fields: { "shown.count": { type: "number", start: 0 } },
    children: {
      drum: { library: "stand-in-drum", version },
      show: {
        library: "stand-in-show",
        version,
        orchestrations: {
          settle: {
            title: "Settle the drum at once",
            on: { target: "drum", event: "spun" },
            do: [stopDrum],
          },
        },
      },
    },
    orchestrations: {
      everything: {
        title: "Everything at once",
        on: { round: "round-started", claims: ["round-completed"] },
        phase: "before",
        do: [
          {
            block: "if",
            condition: {
              left: { from: "shown.count" },
              is: "above",
              right: { value: 0 },
            },
            then: [
              {
                block: "first-of",
                do: [
                  {
                    block: "for-each",
                    item: "win",
                    in: { from: "claimed" },
                    do: [
                      {
                        block: "together",
                        do: [
                          {
                            block: "call",
                            target: "drum",
                            trigger: "spin",
                            with: {
                              speed: { value: 2 },
                              bet: { value: "250" },
                              word: { value: "Line win" },
                            },
                          },
                          {
                            block: "sequence",
                            do: [
                              {
                                block: "call",
                                target: "show",
                                trigger: "clear",
                                wait: false,
                              },
                              { block: "wait-for-time", ms: 250 },
                            ],
                          },
                        ],
                      },
                    ],
                  },
                  { block: "wait-for-event", target: "drum", event: "pressed" },
                ],
              },
            ],
            else: [
              {
                block: "sequence",
                do: [
                  {
                    block: "set",
                    field: "shown.count",
                    to: { from: "claimed.count" },
                  },
                  { block: "run", orchestration: "helper" },
                ],
              },
            ],
          },
        ],
      },
      helper: {
        title: "Count once more",
        do: [{ block: "set", field: "shown.count", to: { value: 1 } }],
      },
      completed: {
        title: "Round completed",
        on: { round: "round-completed" },
        nothing: true,
      },
      drawn: {
        title: "Stops drawn",
        on: { round: "drawn" },
        nothing: true,
      },
      press: {
        title: "Spin when pressed",
        on: { target: "drum", event: "pressed" },
        phase: "after",
        do: [stopDrum],
      },
    },
  },
} satisfies Json;
