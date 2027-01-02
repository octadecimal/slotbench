import type {
  ModuleDescriptor,
  Offer,
  SystemDescriptor,
} from "./descriptor.ts";
import type { ReferenceTarget } from "./group.ts";
import type { Json } from "./values.ts";

/** What a trigger, an event or a read carries, by the names its descriptor gives. */
export type Data = Readonly<Record<string, Json>>;

/** A running module, system or group. All three look the same from outside. */
export interface Running {
  /**
   * Calls a trigger. Resolves with what the finishing event carries, once that event
   * has been announced. Rejects when the trigger fails. Never settles when a snap cut
   * the trigger short.
   */
  call(trigger: string, data?: Data): Promise<Data>;
  /** Hears every event. Returns the function that stops listening. */
  listen(listener: (event: string, data: Data) => void): () => void;
  read(name: string, data?: Data): Json;
  /** Draws from the model at once, and cuts short every trigger that has not finished. */
  snap(): void;
  /**
   * What goes on until it is told otherwise comes to an end in its own way, showing
   * what the model has. Its triggers finish as ever.
   */
  rest?(): void;
  /** Display state that can be restored and replayed without announcing events. */
  readonly replay?: {
    remember(): () => void;
    apply(trigger: string, data: Data): void;
  };
}

/** The code behind a `Running`, with one function for each trigger and read. */
export interface Parts {
  /** A trigger finishes when its function does. What it returns, the event carries. */
  readonly triggers: Readonly<
    Record<string, (data: Data) => Data | void | Promise<Data | void>>
  >;
  readonly reads?: Readonly<Record<string, (data: Data) => Json>>;
  /** Must also stop anything a trigger left moving. */
  snap?(): void;
  /** Has anything that goes on until it is told otherwise. */
  rest?(): void;
}

const quietResults = new WeakSet<Data>();

/** Marks a trigger result so `createRunning` settles the call without announcing its finishing event. */
export function quietly<T extends Data>(data: T): T {
  quietResults.add(data);
  return data;
}

/**
 * Runs the parts behind the shared interface, so that finishing events are announced
 * in one way. `announce` is for the other events. Whoever listens never snaps or jumps
 * inside the announcement, only after it.
 */
export function createRunning(
  offer: Offer,
  build: (announce: (event: string, data?: Data) => void) => Parts,
): Running {
  const listeners = new Set<(event: string, data: Data) => void>();
  const announce = (event: string, data: Data = {}) => {
    if (!Object.hasOwn(offer.events, event)) {
      throw new Error(`"${event}" is not one of the events it publishes.`);
    }
    for (const listener of [...listeners]) listener(event, data);
  };
  const parts = build(announce);
  let snaps = 0;

  return {
    async call(name, data = {}) {
      const trigger = Object.hasOwn(offer.triggers, name)
        ? offer.triggers[name]
        : undefined;
      const part = parts.triggers[name];
      if (!trigger || !part) throw new Error(`There is no trigger "${name}".`);
      const before = snaps;
      let result: Data = {};
      try {
        result = (await part(data)) ?? {};
      } catch (error) {
        if (snaps === before) throw error;
      }
      if (snaps !== before) return new Promise<never>(() => {});
      if (!quietResults.has(result)) announce(trigger.finishes, result);
      return result;
    },
    listen(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    read(name, data = {}) {
      const part = Object.hasOwn(offer.reads, name)
        ? parts.reads?.[name]
        : undefined;
      if (!part) throw new Error(`There is no read "${name}".`);
      return part(data);
    },
    snap() {
      snaps += 1;
      parts.snap?.();
    },
    rest() {
      parts.rest?.();
    },
  };
}

/** A module's view of the game model. Only actions and the engine write to it. */
export interface ModelReader {
  read(field: string): Json;
  /** Runs the listener after any of the fields changes. Returns how to stop. */
  subscribe(fields: readonly string[], listener: () => void): () => void;
}

/**
 * A system as a module sees it. `System` is the typed interface a module uses, and the
 * descriptor is what orchestrations use. The system's contract in the core exports one.
 */
export interface SystemContract<System> {
  readonly descriptor: SystemDescriptor;
  /** Only carries the type. It is never set. */
  readonly system?: System;
}

/** A system the engine provides, or its stand-in. */
export interface RunningSystem<System> {
  readonly contract: SystemContract<System>;
  readonly system: System;
  readonly running: Running;
}

/** Everything a module may use. It never sees another module. */
export interface ModuleContext {
  /** Every setting of the descriptor, with defaults filled in. */
  readonly settings: Readonly<Record<string, string | number | boolean>>;
  /** A reference that is not set is missing. The module skips that part. */
  readonly references: Readonly<Record<string, ReferenceTarget | undefined>>;
  readonly model: ModelReader;
  /**
   * The word for a key in the player's language, or the key when there is none. A word
   * that is missing is reported for the module.
   */
  word(key: string): string;
  system<System>(contract: SystemContract<System>): System;
}

export type CreateModule = (
  context: ModuleContext,
  descriptor: ModuleDescriptor,
) => Running;
