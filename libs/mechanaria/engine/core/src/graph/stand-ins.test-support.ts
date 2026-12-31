import {
  createRunning,
  defineGroup,
  defineModule,
  mustPass,
  type Data,
  type Json,
  type ModuleContext,
  type Registry,
  type RunningSystem,
} from "../contract/index.ts";
import { checkGame } from "../document/index.ts";
import { engineFields } from "../engine/index.ts";
import { createStandInClock } from "../systems/clock/index.ts";
import { buildGraph, type SceneTrees } from "./index.ts";

const data = { type: "data" } as const;

/**
 * The one module of these tests. It shows a model field, takes clock time to move, and
 * hands out what it was given.
 */
const lampDescriptor = {
  name: "test-lamp-frontend",
  version: "0.1.0",
  title: "Lamp",
  about: "Shows a value.",
  settings: {
    name: { type: "text", title: "Name", default: "lamp" },
    ms: { type: "number", title: "Time to move", default: 10, max: 1000 },
    speaks: { type: "boolean", title: "Announces a snap", default: false },
    shows: { type: "field", title: "Shows", of: "data", default: "shown.lamp" },
  },
  triggers: {
    move: { with: { to: data }, finishes: "moved" },
    fail: { finishes: "moved" },
  },
  events: { moved: { with: { to: data } }, pressed: { with: { by: data } } },
  references: {
    root: { kind: "element", title: "Lamp" },
    face: { kind: "element", title: "Face", part: "face" },
    click: { kind: "sound", title: "Click" },
  },
  fields: { "shown.lamp": { type: "data", start: "off" } },
};

/** A lamp that a graph made. */
export interface Lamp {
  readonly settings: ModuleContext["settings"];
  readonly references: ModuleContext["references"];
  readonly context: ModuleContext;
  readonly calls: Data[];
  /** What is on screen: a value, or `moving`. */
  readonly drawn: () => Json;
  readonly snaps: () => number;
  /** How often the model told it of a change. */
  readonly told: () => number;
  readonly press: (by?: Json) => void;
}

/** A library of lamps. Each one made is in `lamps`, by its setting `name`. */
export function createLamps({ optionalFace = false } = {}) {
  const lamps: Record<string, Lamp> = {};
  const published = {
    ...lampDescriptor,
    references: {
      ...lampDescriptor.references,
      face: { ...lampDescriptor.references.face, optional: optionalFace },
    },
  };
  const library = defineModule(published, (context, descriptor) => {
    const { settings, references, model } = context;
    const field = settings["shows"] as string;
    const calls: Data[] = [];
    const waits = new Set<() => void>();
    let drawn = model.read(field);
    let snaps = 0;
    let told = 0;
    let press: (by: Json) => void = () => {};
    model.subscribe([field], () => {
      told += 1;
      if (drawn !== "moving") drawn = model.read(field);
    });
    const later = () =>
      new Promise<void>((resolve) => {
        const cancel = clockOf(context).after(settings["ms"] as number, () => {
          waits.delete(cancel);
          resolve();
        });
        waits.add(cancel);
      });
    const running = createRunning(descriptor, (announce) => {
      press = (by) => announce("pressed", { by });
      return {
        triggers: {
          async move({ to = null }) {
            const before = snaps;
            calls.push({ to });
            drawn = "moving";
            await later();
            if (snaps !== before) return {};
            drawn = to;
            return { to };
          },
          async fail() {
            await later();
            throw new Error("it broke");
          },
        },
        snap() {
          snaps += 1;
          for (const cancel of waits) cancel();
          waits.clear();
          drawn = model.read(field);
          if (settings["speaks"]) announce("pressed", { by: "snap" });
        },
      };
    });
    lamps[settings["name"] as string] = {
      settings,
      references,
      context,
      calls,
      drawn: () => drawn,
      snaps: () => snaps,
      told: () => told,
      press: (by = null) => press(by),
    };
    return running;
  });
  return { library, lamps };
}

function clockOf(context: ModuleContext) {
  return context.system(createStandInClock().contract);
}

export const lamp = (name: string, more: Record<string, unknown> = {}) => {
  const { settings, ...rest } = more as { settings?: object };
  return {
    library: "test-lamp-frontend",
    version: "0.1.0",
    settings: { name, shows: `shown.${name}`, ...settings },
    ...rest,
  };
};
export const link = (library: string, more: object = {}) => ({
  library,
  version: "0.1.0",
  ...more,
});
export const own = (group: object) => ({ title: "Own", group });
export const library = (name: string, group: object) =>
  defineGroup({ name, version: "0.1.0", title: name, about: name, ...group });
/** Declares what lamps of these names show. */
export const shown = (...names: string[]) =>
  Object.fromEntries(
    names.map((name) => [`shown.${name}`, { type: "data", start: "off" }]),
  );

/** A game whose frontend is this group. */
export const gameOf = (frontend: object, more: object = {}) =>
  mustPass(
    "The test's game",
    checkGame({
      schemaVersion: 1,
      title: "Test",
      math: { identity: "0".repeat(64) },
      scenes: { table: { revision: "1" } },
      stage: ["table"],
      sounds: { chime: { title: "Chime", kind: "effect" } },
      frontend,
      backend: {},
      ...more,
    }),
  );

/** Builds a running graph of lamps, and gives everything a test looks at. */
export function run(
  frontend: object,
  {
    groups = [],
    scenes = {},
    game = {},
    systems = [],
  }: {
    readonly groups?: Registry;
    readonly scenes?: SceneTrees;
    readonly game?: object;
    /** Besides the clock. */
    readonly systems?: readonly RunningSystem<unknown>[];
  } = {},
) {
  const { library, lamps } = createLamps();
  const clock = createStandInClock();
  const reported: unknown[] = [];
  const built = buildGraph({
    game: gameOf(frontend, game),
    side: "frontend",
    libraries: [library, ...groups],
    systems: [clock, ...systems],
    engineFields,
    scenes,
    language: () => "en",
    report: (failure) => reported.push(failure),
  });
  const graph = mustPass("The test's graph", built);
  const lampOf = (name: string) => {
    const found = lamps[name];
    if (!found) throw new Error(`No lamp is called "${name}".`);
    return found;
  };
  const log: string[] = [];
  for (const field of Object.keys(graph.model.fields)) {
    graph.model.reader.subscribe([field], () => {
      const value = JSON.stringify(graph.model.reader.read(field));
      log.push(`${clock.system.now()} ${field} ${value}`);
    });
  }
  return {
    graph,
    clock,
    reported,
    /** Each change of the model, after the time it came. */
    log,
    lamp: lampOf,
    /** The running child, or exposed child, of the top group. */
    child: (name: string) => {
      const target = graph.scope.targets[name];
      if (!target) throw new Error(`There is no "${name}".`);
      return target.running;
    },
    allDrawn: () =>
      Object.values(lamps).every(
        ({ drawn, settings }) =>
          drawn() === graph.model.reader.read(settings["shows"] as string),
      ),
    advance: async (ms: number) => {
      for (let passed = 0; passed < ms; passed += 1) {
        await settle();
        clock.advance(1);
      }
      await settle();
    },
  };
}

/** Lets everything that waits for no clock happen. */
export async function settle() {
  for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
}

export const move = (target: string, to: Json, more = {}) => ({
  block: "call",
  target,
  trigger: "move",
  with: { to: { value: to } },
  ...more,
});
export const call = (target: string, trigger: string, more = {}) => ({
  block: "call",
  target,
  trigger,
  ...more,
});
export const set = (field: string, value: Json) => ({
  block: "set",
  field,
  to: { value },
});
export const keep = (field: string, from: string) => ({
  block: "set",
  field,
  to: { from },
});
export const wait = (ms: number) => ({ block: "wait-for-time", ms });
export const hear = (target: string, event: string) => ({
  block: "wait-for-event",
  target,
  event,
});
export const together = (...blocks: readonly unknown[]) => ({
  block: "together",
  do: blocks,
});
/** An orchestration that answers a kind of recorded event. */
export const onRound = (round: string, blocks: unknown[], more = {}) => ({
  title: round,
  on: { round, ...("claims" in more ? { claims: more.claims } : {}) },
  ...("phase" in more ? { phase: more.phase } : {}),
  do: blocks,
});
export const onTrigger = (trigger: string, ...blocks: readonly unknown[]) => ({
  title: trigger,
  on: { trigger },
  do: blocks,
});
export const onEvent = (
  target: string,
  event: string,
  ...blocks: readonly unknown[]
) => ({ title: event, on: { target, event }, do: blocks });

/** A recorded event. */
export const event = (kind: string, more: Record<string, Json> = {}) => ({
  sequence: 0,
  payload: { kind, ...more },
});
