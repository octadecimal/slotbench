// A small made-up game: two modules in a linked group, and one module beside it.
import {
  createRunning,
  defineGroup,
  defineModule,
  type Json,
  type ModuleLibrary,
} from "mechanaria-engine-core/contract";
import type { World } from "mechanaria-engine-core/document";
import { engineFields } from "mechanaria-engine-core/engine";
import type { MathFacts } from "mechanaria-engine-core/math";
import type { SampleRound } from "../rounds/index.ts";
import type { StudioElement, StudioScene } from "../scenes/index.ts";

const version = "1.0.0";
const identity = "1".repeat(64);

function module(descriptor: Readonly<Record<string, Json>>): ModuleLibrary {
  return defineModule({ version, ...descriptor }, (_context, published) =>
    createRunning(published, () => ({ triggers: {} })),
  );
}

const root = { kind: "element", title: "Where it is" };
const part = (title: string, name: string) => ({
  kind: "element",
  title,
  part: name,
});
const sound = (title: string) => ({ kind: "sound", title });

const lamp = module({
  name: "stand-in-lamp",
  title: "Lamp",
  about: "Lights up.",
  settings: {
    brightness: {
      type: "number",
      title: "Brightness",
      default: 1,
      min: 0,
      max: 5,
    },
    color: {
      type: "choice",
      title: "Color",
      options: ["red", "green"],
      default: "red",
    },
    blinks: { type: "boolean", title: "Blinks", default: false },
  },
  references: { root, glow: part("Glow", "glow"), sound: sound("Sound") },
  drawnByCode: [{ what: "The light", until: "Scenaria draws it." }],
});

const counter = module({
  name: "stand-in-counter",
  title: "Counter",
  about: "Counts up.",
  settings: {
    time: {
      type: "number",
      title: "Count-up time",
      default: 500,
      unit: "ms",
      min: 0,
    },
    start: { type: "money", title: "Starts at", default: "0" },
  },
  references: { root, value: part("Number", "value"), tick: sound("Tick") },
});

const button = module({
  name: "stand-in-button",
  title: "Button",
  about: "Can be pressed.",
  settings: { label: { type: "text", title: "Label", default: "Go" } },
  references: { root, face: part("Face", "face"), press: sound("Press") },
});

const meter = defineGroup({
  name: "stand-in-meter",
  version,
  title: "Meter",
  about: "A lamp and a counter.",
  children: {
    lamp: {
      library: "stand-in-lamp",
      version,
      settings: { color: "green" },
    },
    counter: {
      library: "stand-in-counter",
      version,
      settings: { time: 800 },
      references: { tick: { sound: "tick" } },
    },
  },
  exposes: {
    settings: {
      time: { child: "counter", setting: "time" },
      brightness: { child: "lamp", setting: "brightness" },
    },
  },
});

export const standInWorld: World = {
  libraries: [lamp, counter, button, meter],
  systems: [],
  engineFields,
};

export const standInMath: MathFacts = {
  identity,
  symbols: ["cherry"],
  grid: { reels: 3, rows: 3 },
  modes: ["base"],
  events: ["round-started", "round-completed"],
};

const inScene = (element: string) => ({ scene: "main", element });

export const standInGame = {
  schemaVersion: 1,
  title: "Stand-in",
  math: { identity },
  scenes: { main: { revision: "1" } },
  stage: ["main"],
  sounds: {
    ping: { title: "Ping", kind: "effect" },
    tick: { title: "Tick", kind: "effect" },
    click: { title: "Click", kind: "effect" },
  },
  frontend: {
    children: {
      meter: {
        library: "stand-in-meter",
        version,
        settings: { brightness: 3 },
        references: {
          "lamp.root": inScene("lamp"),
          "lamp.sound": { sound: "ping" },
          "counter.root": inScene("counter"),
          "counter.value": inScene("spare"),
        },
      },
      button: {
        library: "stand-in-button",
        version,
        settings: { label: "Spin" },
        references: {
          root: inScene("button"),
          press: { sound: "click" },
        },
      },
    },
    orchestrations: {
      started: {
        title: "Round started",
        on: { round: "round-started" },
        nothing: true,
      },
      completed: {
        title: "Round completed",
        on: { round: "round-completed" },
        nothing: true,
      },
    },
  },
  backend: {},
} satisfies Json;

const element = (
  id: string,
  name: string,
  children: readonly StudioElement[] = [],
): StudioElement => ({
  id,
  name,
  kind: children.length > 0 ? "group" : "shape",
  children,
});

export const standInScenes: Readonly<Record<string, StudioScene>> = {
  main: {
    id: "main",
    revision: "1",
    grid: { columns: 3, rows: 3 },
    symbols: [],
    elements: [
      element("lamp", "lamp", [element("lamp-glow", "glow")]),
      element("counter", "counter", [element("counter-value", "value")]),
      element("button", "button", [element("button-face", "face")]),
      element("spare", "spare"),
    ],
  },
};

export const standInRound: SampleRound = {
  id: "win",
  title: "A win",
  session: {
    balance: "10000",
    currency: "USD",
    language: "en",
    rules: {
      betLevels: ["100"],
      minimumSpinMs: 0,
      autoplay: false,
      quickStop: false,
      turbo: false,
    },
  },
  answer: {
    outcome: "settled",
    requestId: "request-0001",
    bet: "100",
    balance: "10100",
    round: {
      evaluatorVersion: 4,
      events: [
        {
          sequence: 0,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: { kind: "round-started" },
        },
        {
          sequence: 1,
          modePath: ["base"],
          delta: "0",
          runningTotal: "0",
          payload: { kind: "round-completed", reason: "finished" },
        },
      ],
      rules: { cap: "8000000", stepLimit: 4096 },
      seed: Array.from({ length: 32 }, () => 0),
      snapshotId: identity,
      streamVersion: 1,
      total: "0",
      version: 1,
      wager: "1000000",
    },
  },
};
