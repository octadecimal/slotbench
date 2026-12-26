// Groups with every kind of edge: what they expose, what they answer themselves, a child
// exposed whole, a group inside a group and a replaced orchestration.
import {
  createRunning,
  defineGroup,
  defineModule,
} from "mechanaria-engine-core/contract";
import type { World } from "mechanaria-engine-core/document";
import { standInGame, standInWorld } from "./game.ts";

const version = "1.0.0";

const wheel = defineModule(
  {
    name: "stand-in-wheel",
    version,
    title: "Wheel",
    about: "Turns.",
    settings: {
      turns: { type: "number", title: "Turns", default: 3, min: 1 },
    },
    references: { root: { kind: "element", title: "Where it is" } },
    triggers: {
      spin: { with: { speed: { type: "number" } }, finishes: "spun" },
      stop: { finishes: "stopped" },
    },
    events: { spun: {}, stopped: {}, tick: {} },
  },
  (_context, published) =>
    createRunning(published, () => ({
      triggers: { spin: () => {}, stop: () => {} },
    })),
);

const turner = defineGroup({
  name: "stand-in-turner",
  version,
  title: "Turner",
  about: "A wheel that starts itself.",
  children: { wheel: { library: "stand-in-wheel", version } },
  orchestrations: {
    started: {
      title: "Turn at the start",
      on: { round: "round-started" },
      do: [{ block: "call", target: "wheel", trigger: "stop" }],
    },
    again: {
      title: "Turn again",
      on: { target: "wheel", event: "tick" },
      do: [{ block: "call", target: "wheel", trigger: "stop" }],
    },
  },
});

export const groupsWorld: World = {
  ...standInWorld,
  libraries: [...standInWorld.libraries, wheel, turner],
};

export const groupsGame = {
  ...standInGame,
  frontend: {
    children: {
      cabinet: {
        title: "Cabinet",
        group: {
          children: {
            wheel: { library: "stand-in-wheel", version },
            lamp: { library: "stand-in-lamp", version },
            drawer: {
              title: "Drawer",
              group: {
                children: { wheel: { library: "stand-in-wheel", version } },
                triggers: { shut: { finishes: "closed" } },
                orchestrations: {
                  shutIt: {
                    title: "Shut it",
                    on: { trigger: "shut" },
                    do: [{ block: "call", target: "wheel", trigger: "stop" }],
                  },
                },
              },
            },
          },
          triggers: { celebrate: { finishes: "celebrated" } },
          exposes: {
            triggers: {
              spin: { child: "wheel", trigger: "spin" },
              shut: { child: "drawer", trigger: "shut" },
            },
            events: { clicked: { child: "wheel", event: "tick" } },
            settings: { turns: { child: "wheel", setting: "turns" } },
            children: { light: "lamp" },
          },
          orchestrations: {
            celebrateIt: {
              title: "Celebrate",
              on: { trigger: "celebrate" },
              do: [
                {
                  block: "together",
                  do: [
                    { block: "call", target: "wheel", trigger: "stop" },
                    { block: "run", orchestration: "rest" },
                  ],
                },
              ],
            },
            rest: {
              title: "Rest",
              do: [{ block: "wait-for-time", ms: 10 }],
            },
          },
        },
      },
      turner: {
        library: "stand-in-turner",
        version,
        references: {
          "wheel.root": { scene: "main", element: "spare" },
        },
        orchestrations: {
          again: {
            title: "Turn twice",
            on: { target: "wheel", event: "tick" },
            do: [{ block: "call", target: "wheel", trigger: "stop" }],
          },
        },
      },
    },
    orchestrations: {},
  },
};
