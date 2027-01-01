import {
  createRunning,
  type RunningSystem,
  type SystemContract,
} from "../../contract/index.ts";

export * from "./frame-meter.ts";

/** Whole-frame timing emitted when a clock frame completes. */
export interface ClockFrame {
  readonly startMs: number;
  readonly endMs: number;
  readonly moving: boolean;
  /** Browser `requestAnimationFrame` timestamp for this frame, when available. */
  readonly rafTime?: number;
}

/** Time for the engine and the modules. Both sides have a clock. */
export interface Clock {
  /** Milliseconds since the start of 1970. It never goes back. */
  now(): number;
  /** Runs once, after the time has passed. Returns the function that calls it off. */
  after(ms: number, run: () => void): () => void;
  /**
   * Runs before each picture is drawn, until the returned function is called. A movement
   * that goes on until the player does something, such as an open reel's loop, is `atRest`.
   */
  eachFrame(
    run: (now: number) => void,
    options?: { readonly atRest?: boolean },
  ): () => void;
  /** Runs once per frame after all `eachFrame` listeners and before drawing. */
  afterEachFrame?(run: (now: number) => void): () => void;
  /**
   * When a frame of the clock is running (between `eachFrame` listeners and the end-of-frame
   * paint slot), queues `run` to execute once in the same frame after all microtasks drain,
   * receiving the exact timestamp sampled for that frame, and returns the function that calls
   * it off. Returns `undefined` outside a frame.
   */
  afterFrame?(run: (now: number) => void): (() => void) | undefined;
  /** Observes completed clock frames (from `eachFrame` start through `afterFrame` end). */
  observeFrames?(run: (frame: ClockFrame) => void): () => void;
  /** Observes transitions into and out of continuous movement (`eachFrame` listeners active). */
  observeMoving?(run: (moving: boolean, atMs: number) => void): () => void;
  /** Observes whether all that still runs each frame is `atRest`. */
  observeRestOnly?(run: (restOnly: boolean, atMs: number) => void): () => void;
}

export const clock: SystemContract<Clock> = {
  descriptor: {
    name: "clock",
    about: "Tells the time. Orchestrations wait with a block instead.",
    triggers: {},
    events: {},
    reads: {
      now: {
        about: "Milliseconds since the start of 1970.",
        with: {},
        gives: "number",
      },
    },
  },
};

/** A clock for tests. Time passes only when a test says so. */
export interface StandInClock extends RunningSystem<Clock> {
  /** Lets time pass. Whatever falls due runs in order, and is told its own time. */
  advance(ms: number): void;
  /** How many waits and frame listeners are left. */
  waiting(): number;
  /** How many of those listeners are `atRest`. */
  resting(): number;
}

const frame = 16;

export function createStandInClock(start = 0): StandInClock {
  let now = start;
  let made = 0;
  const rest = new Set<object>();
  const waits = new Set<{
    due: number;
    phase: number;
    order: number;
    run: () => void;
  }>();

  const schedule = (ms: number, phase: number, run: () => void) => {
    const wait = { due: now + Math.max(0, ms), phase, order: made++, run };
    waits.add(wait);
    return () => void waits.delete(wait);
  };
  const after = (ms: number, run: () => void) => schedule(ms, 0, run);
  const loopFrame = (
    phase: number,
    run: (now: number) => void,
    atRest = false,
  ) => {
    let cancel = schedule(frame, phase, function next() {
      cancel = schedule(frame, phase, next);
      run(now);
    });
    const listener = {};
    if (atRest) rest.add(listener);
    return () => {
      rest.delete(listener);
      cancel();
    };
  };
  const system: Clock = {
    now: () => now,
    after,
    eachFrame: (run, options) => loopFrame(0, run, options?.atRest),
    afterEachFrame: (run) => loopFrame(1, run),
  };

  return {
    contract: clock,
    system,
    running: createRunning(clock.descriptor, () => ({
      triggers: {},
      reads: { now: () => now },
    })),
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const [next] = [...waits]
          .filter(({ due }) => due <= end)
          .sort(
            (a, b) => a.due - b.due || a.phase - b.phase || a.order - b.order,
          );
        if (!next) break;
        waits.delete(next);
        now = Math.max(now, next.due);
        next.run();
      }
      now = end;
    },
    waiting: () => waits.size,
    resting: () => rest.size,
  };
}
