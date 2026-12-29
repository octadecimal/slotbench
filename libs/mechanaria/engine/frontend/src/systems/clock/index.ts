import {
  createRunning,
  type RunningSystem,
} from "mechanaria-engine-core/contract";
import { clock, type Clock } from "mechanaria-engine-core/systems/clock";

type Timer = ReturnType<typeof setTimeout>;

/** With more milliseconds than this, `setTimeout` does not wait at all. */
const longestTimer = 2 ** 31 - 1;

export interface PageClock extends RunningSystem<Clock> {
  /** Drops every wait and every frame listener, for good. */
  readonly stop: () => void;
}

/** The clock of a page. Frame listeners stand still while the page is hidden. */
export function createClock(): PageClock {
  const now = () => performance.timeOrigin + performance.now();
  const listeners = new Set<(now: number) => void>();
  const afters = new Set<(now: number) => void>();
  const timers = new Set<Timer>();
  let stopped = false;
  let inFrame = false;
  let frameTime = 0;
  let asked: number | undefined;
  let afterAsked: number | undefined;

  const cancelFrame = () => {
    if (asked !== undefined) cancelAnimationFrame(asked);
    if (afterAsked !== undefined) cancelAnimationFrame(afterAsked);
    asked = undefined;
    afterAsked = undefined;
  };
  // Ask for two callbacks in a row: the browser runs both in the same animation frame in
  // order and drains microtasks between them, before painting. So whatever `eachFrame`
  // listeners or their microtasks change is drawn once in the same frame, at the same time.
  const ask = () => {
    if (stopped || asked !== undefined || afterAsked !== undefined) return;
    if (listeners.size === 0) return;
    asked = requestAnimationFrame(frame);
    afterAsked = requestAnimationFrame(after);
  };
  const frame = () => {
    asked = undefined;
    inFrame = true;
    frameTime = now();
    for (const run of [...listeners]) if (listeners.has(run)) run(frameTime);
  };
  const after = () => {
    afterAsked = undefined;
    inFrame = false;
    const time = frameTime;
    const pending = [...afters];
    afters.clear();
    for (const run of pending) {
      if (stopped) break;
      run(time);
    }
    ask();
  };
  return {
    contract: clock,
    system: {
      now,
      after(ms, run) {
        if (stopped) return () => {};
        let timer: Timer;
        const wait = (left: number) => {
          const next = Math.min(left, longestTimer);
          timer = setTimeout(() => {
            timers.delete(timer);
            if (left > next) wait(left - next);
            else run();
          }, next);
          timers.add(timer);
        };
        wait(ms);
        return () => {
          clearTimeout(timer);
          timers.delete(timer);
        };
      },
      eachFrame(run) {
        if (stopped) return () => {};
        const listener = (time: number) => run(time);
        listeners.add(listener);
        ask();
        return () => {
          listeners.delete(listener);
          if (asked !== undefined && listeners.size === 0) cancelFrame();
        };
      },
      afterFrame(run) {
        if (stopped || !inFrame) return undefined;
        afters.add(run);
        return () => void afters.delete(run);
      },
    },
    running: createRunning(clock.descriptor, () => ({
      triggers: {},
      reads: { now },
    })),
    stop() {
      stopped = true;
      inFrame = false;
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      listeners.clear();
      afters.clear();
      cancelFrame();
    },
  };
}
