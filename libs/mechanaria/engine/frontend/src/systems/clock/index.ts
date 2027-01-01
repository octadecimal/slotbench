import {
  createRunning,
  type RunningSystem,
} from "mechanaria-engine-core/contract";
import {
  clock,
  type Clock,
  type ClockFrame,
} from "mechanaria-engine-core/systems/clock";

type Timer = ReturnType<typeof setTimeout>;

/** With more milliseconds than this, `setTimeout` does not wait at all. */
const longestTimer = 2 ** 31 - 1;

export interface ClockOptions {
  /** Optional frame rate limit, from 30 to 240. */
  readonly maxFrameRate?: number | undefined;
}

export interface PageClock extends RunningSystem<Clock> {
  /** Drops every wait and every frame listener, for good. */
  readonly stop: () => void;
}

/** The clock of a page. Frame listeners stand still while the page is hidden. */
export function createClock(options?: ClockOptions): PageClock {
  const now = () => performance.timeOrigin + performance.now();
  const step =
    options?.maxFrameRate !== undefined
      ? 1000 / options.maxFrameRate
      : undefined;
  const listeners = new Set<(now: number) => void>();
  const restListeners = new Set<(now: number) => void>();
  const restObservers = new Set<(restOnly: boolean, atMs: number) => void>();
  let restOnly = false;
  const lateListeners = new Set<(now: number) => void>();
  const afters = new Set<(now: number) => void>();
  const frameObservers = new Set<(frame: ClockFrame) => void>();
  const movingObservers = new Set<(moving: boolean, atMs: number) => void>();
  const timers = new Set<Timer>();
  let stopped = false;
  let inFrame = false;
  let skipped = false;
  let due = 0;
  let frameTime = 0;
  let frameStartMs = 0;
  let frameRafTime: number | undefined;
  let frameMoving = false;
  let moving = false;
  let asked: number | undefined;
  let afterAsked: number | undefined;
  let finishAsked: number | undefined;

  const setMoving = (next: boolean) => {
    if (next === moving) return;
    moving = next;
    const at = now();
    for (const observer of [...movingObservers]) observer(moving, at);
  };

  const hasListeners = () => listeners.size + lateListeners.size > 0;
  const checkRest = () => {
    const next =
      hasListeners() &&
      lateListeners.size === 0 &&
      listeners.size === restListeners.size;
    if (next === restOnly) return;
    restOnly = next;
    const at = now();
    for (const observer of [...restObservers]) observer(next, at);
  };
  const cancelFrame = () => {
    if (asked !== undefined) cancelAnimationFrame(asked);
    if (afterAsked !== undefined) cancelAnimationFrame(afterAsked);
    if (finishAsked !== undefined) cancelAnimationFrame(finishAsked);
    asked = undefined;
    afterAsked = undefined;
    finishAsked = undefined;
  };
  // Ask for two callbacks in a row: the browser runs both in the same animation frame in
  // order and drains microtasks between them, before painting. So whatever `eachFrame`
  // listeners or their microtasks change is drawn once in the same frame, at the same time.
  // When someone observes frame timing, ask for a third callback in the same animation
  // frame so post-draw microtask work is included in the measured frame duration.
  const ask = () => {
    if (
      stopped ||
      asked !== undefined ||
      afterAsked !== undefined ||
      finishAsked !== undefined
    ) {
      return;
    }
    if (!hasListeners()) {
      due = 0;
      return;
    }
    asked = requestAnimationFrame(frame);
    afterAsked = requestAnimationFrame(after);
    if (frameObservers.size > 0) {
      finishAsked = requestAnimationFrame(finish);
    }
  };
  const frame = (rafTime?: number) => {
    asked = undefined;
    if (step !== undefined) {
      const sample = rafTime ?? performance.now();
      if (due !== 0 && sample < due - 3) {
        skipped = true;
        return;
      }
      due = due === 0 || sample - due > 50 ? sample + step : due + step;
    }
    skipped = false;
    inFrame = true;
    frameStartMs = now();
    frameTime = frameStartMs;
    frameRafTime = rafTime;
    frameMoving = hasListeners();
    for (const run of [...listeners]) if (listeners.has(run)) run(frameTime);
    for (const run of [...lateListeners]) {
      if (lateListeners.has(run)) run(frameTime);
    }
  };
  const completeFrame = () => {
    if (!stopped && frameObservers.size > 0) {
      const endMs = now();
      const info: ClockFrame = {
        startMs: frameStartMs,
        endMs,
        moving: frameMoving,
        ...(frameRafTime !== undefined && { rafTime: frameRafTime }),
      };
      for (const observer of [...frameObservers]) observer(info);
    }
    if (!hasListeners()) setMoving(false);
    ask();
  };
  const finish = () => {
    finishAsked = undefined;
    completeFrame();
  };
  const after = () => {
    afterAsked = undefined;
    if (skipped) {
      skipped = false;
      if (finishAsked !== undefined) {
        cancelAnimationFrame(finishAsked);
        finishAsked = undefined;
      }
      if (!hasListeners()) setMoving(false);
      ask();
      return;
    }
    inFrame = false;
    const time = frameTime;
    const pending = [...afters];
    afters.clear();
    for (const run of pending) {
      if (stopped) break;
      run(time);
    }
    if (finishAsked !== undefined) {
      // Wait for the third rAF callback in this same animation frame so any
      // microtasks queued during `after` finish before `endMs` is sampled.
      return;
    }
    completeFrame();
  };
  const subscribeFrame = (
    set: Set<(now: number) => void>,
    run: (now: number) => void,
    atRest = false,
  ) => {
    if (stopped) return () => {};
    const listener = (time: number) => run(time);
    set.add(listener);
    if (atRest) restListeners.add(listener);
    checkRest();
    setMoving(true);
    ask();
    return () => {
      set.delete(listener);
      restListeners.delete(listener);
      checkRest();
      if (!hasListeners()) {
        if (asked !== undefined) cancelFrame();
        if (!inFrame && afterAsked === undefined && finishAsked === undefined) {
          setMoving(false);
        }
      }
    };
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
      eachFrame: (run, options) =>
        subscribeFrame(listeners, run, options?.atRest),
      afterEachFrame: (run) => subscribeFrame(lateListeners, run),
      afterFrame(run) {
        if (stopped || !inFrame) return undefined;
        afters.add(run);
        return () => void afters.delete(run);
      },
      observeFrames(run) {
        if (stopped) return () => {};
        frameObservers.add(run);
        return () => void frameObservers.delete(run);
      },
      observeRestOnly(run) {
        if (stopped) return () => {};
        restObservers.add(run);
        return () => void restObservers.delete(run);
      },
      observeMoving(run) {
        if (stopped) return () => {};
        movingObservers.add(run);
        return () => void movingObservers.delete(run);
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
      lateListeners.clear();
      restListeners.clear();
      checkRest();
      setMoving(false);
      afters.clear();
      frameObservers.clear();
      movingObservers.clear();
      restObservers.clear();
      cancelFrame();
    },
  };
}
