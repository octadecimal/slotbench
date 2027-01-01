import type { ModelReader } from "mechanaria-engine-core/contract";
import type { MeterSnapshot } from "mechanaria-engine-core/systems/clock";
import type { PageStage } from "mechanaria-engine-frontend/systems/stage";

export interface SpinWindow {
  readonly KeyboardEvent: new (
    type: string,
    init: {
      readonly key: string;
      readonly code: string;
      readonly bubbles: boolean;
    },
  ) => Event;
  dispatchEvent(event: Event): boolean;
}

export interface MeterStage {
  readonly meter: PageStage["meter"];
}
export interface CanvasInfo {
  readonly width: number;
  readonly height: number;
  readonly cssWidth: number;
  readonly cssHeight: number;
  readonly renderer: string;
}

/** Thrown when movement does not stop within the stillness wait window. */
export class StillMovingError extends Error {
  constructor(timeoutMs: number) {
    const seconds = Math.max(1, Math.round(timeoutMs / 1000));
    super(`no judgement: still moving after ${seconds} s`);
    this.name = "StillMovingError";
  }
}

/** Thrown when the screen refresh rate cannot be measured reliably (e.g. stayed hidden). */
export class ScreenRateError extends Error {
  constructor(
    message = "no judgement: could not measure screen rate (too few visible frames)",
  ) {
    super(message);
    this.name = "ScreenRateError";
  }
}

/** Returns the same URL without the `check` query parameter while keeping all other parameters. */
export function playGameHref(currentHref: string): string {
  const url = new URL(currentHref);
  url.searchParams.delete("check");
  return url.href;
}

export interface MeasureScreenRateOptions {
  /** Minimum consecutive visible intervals required before accepting a rate. */
  readonly minIntervals?: number;
  /** Maximum total wall time before rejecting with `ScreenRateError`. */
  readonly maxWaitMs?: number;
}

/**
 * Measures the browser's actual `requestAnimationFrame` rate over `durationMs`.
 * Times intervals between consecutive visible animation frame timestamps starting from the
 * first visible frame, restarts if the page was hidden or stalled, requires at least
 * `minIntervals` (default 20) intervals, and returns `1000 / median(interval)` so a single
 * odd frame cannot shift the measured screen rate. Rejects with `ScreenRateError` if enough
 * visible intervals never arrive within `maxWaitMs`.
 */
export function measureScreenRate(
  durationMs = 1000,
  options?: MeasureScreenRateOptions,
): Promise<number> {
  const minIntervals = options?.minIntervals ?? 20;
  const maxWaitMs = options?.maxWaitMs ?? Math.max(durationMs * 8, 8_000);
  return new Promise<number>((resolve, reject) => {
    let first: number | undefined;
    let prev: number | undefined;
    let rafId: number | undefined;
    let done = false;
    const deltas: number[] = [];

    const resetSample = () => {
      first = undefined;
      prev = undefined;
      deltas.length = 0;
    };

    const doc = typeof document !== "undefined" ? document : undefined;
    const onVisibilityChange = () => {
      resetSample();
    };
    doc?.addEventListener("visibilitychange", onVisibilityChange);

    const cleanup = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (rafId !== undefined) cancelAnimationFrame(rafId);
      doc?.removeEventListener("visibilitychange", onVisibilityChange);
    };

    const timer = setTimeout(() => {
      cleanup();
      reject(new ScreenRateError());
    }, maxWaitMs);

    const tick = (now: number) => {
      rafId = undefined;
      if (done) return;
      if (doc?.hidden) {
        resetSample();
        rafId = requestAnimationFrame(tick);
        return;
      }
      if (first === undefined) {
        first = now;
        prev = now;
        rafId = requestAnimationFrame(tick);
        return;
      }
      const dt = now - prev!;
      prev = now;
      // A long pause (> 250 ms) before enough visible intervals arrived indicates a hidden
      // tab or suspend; restart cleanly from this frame instead of reporting ~0 Hz.
      if (dt > 250 && deltas.length < minIntervals) {
        first = now;
        deltas.length = 0;
        rafId = requestAnimationFrame(tick);
        return;
      }
      if (dt > 0) deltas.push(dt);
      if (now - first >= durationMs && deltas.length >= minIntervals) {
        cleanup();
        deltas.sort((a, b) => a - b);
        const mid = Math.floor(deltas.length / 2);
        const medianDt =
          deltas.length % 2 === 1
            ? deltas[mid]!
            : (deltas[mid - 1]! + deltas[mid]!) / 2;
        resolve(1000 / medianDt);
      } else {
        rafId = requestAnimationFrame(tick);
      }
    };
    rafId = requestAnimationFrame(tick);
  });
}

/** Resolves once the engine's `lifecycle` field is `"idle"`. */
export function waitForIdle(
  model: ModelReader,
  timeoutMs = 15_000,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (model.read("lifecycle") === "idle") {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      unsub();
      reject(new Error(`Timed out waiting for idle after ${timeoutMs} ms.`));
    }, timeoutMs);
    const unsub = model.subscribe(["lifecycle"], () => {
      if (model.read("lifecycle") === "idle") {
        clearTimeout(timer);
        unsub();
        resolve();
      }
    });
  });
}

/**
 * Resolves once no continuous movement is active on the stage meter, apart from what
 * rests, such as an open reel's loop. Rejects with `StillMovingError` if movement is still active after `timeoutMs`.
 */
export function waitForStill(
  stage: MeterStage,
  timeoutMs = 5_000,
): Promise<void> {
  if (!stage.meter.isBusy()) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      unsub();
      if (!stage.meter.isBusy()) {
        resolve();
        return;
      }
      reject(new StillMovingError(timeoutMs));
    }, timeoutMs);
    const unsub = stage.meter.subscribeBusy((busy) => {
      if (!busy) {
        clearTimeout(timer);
        unsub();
        resolve();
      }
    });
  });
}

/** Starts a spin and waits for `lifecycle` to return to `"idle"`. */
export function runOneRound(
  win: SpinWindow,
  model: ModelReader,
  timeoutMs = 20_000,
  triggerSpin?: () => void,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (model.read("lifecycle") !== "idle") {
      reject(
        new Error(
          `Cannot start round while lifecycle is "${model.read("lifecycle") as string}".`,
        ),
      );
      return;
    }
    let started = false;
    const timer = setTimeout(() => {
      unsub();
      reject(
        new Error(
          started
            ? `Round started but did not return to idle within ${timeoutMs} ms.`
            : `Round did not leave idle within ${timeoutMs} ms after spin trigger.`,
        ),
      );
    }, timeoutMs);
    const unsub = model.subscribe(["lifecycle"], () => {
      const state = model.read("lifecycle");
      if (state !== "idle") {
        started = true;
      } else if (started) {
        clearTimeout(timer);
        unsub();
        resolve();
      }
    });
    if (triggerSpin) {
      triggerSpin();
    } else {
      win.dispatchEvent(
        new win.KeyboardEvent("keydown", {
          key: " ",
          code: "Space",
          bubbles: true,
        }),
      );
    }
  });
}

/**
 * Plays one moment and atomically drains the meter snapshot so zero frames between
 * adjacent moments are dropped. When `waitForStillAfter` is true (every moment except
 * one immediately followed by `next-spin`), waits until movement stops (e.g. box fade-out).
 */
export async function playMoment({
  win,
  model,
  stage,
  timeoutMs = 20_000,
  waitForStillAfter = true,
  resetBefore = false,
  movingAtRest = false,
  triggerSpin,
}: {
  readonly win: SpinWindow;
  readonly model: ModelReader;
  readonly stage: MeterStage;
  readonly timeoutMs?: number;
  readonly waitForStillAfter?: boolean;
  readonly resetBefore?: boolean;
  readonly movingAtRest?: boolean;
  readonly triggerSpin?: () => void;
}): Promise<MeterSnapshot> {
  await waitForIdle(model, timeoutMs);
  if (resetBefore) stage.meter.reset();
  await runOneRound(win, model, timeoutMs, triggerSpin);
  if (waitForStillAfter && !movingAtRest) {
    await waitForStill(stage, Math.min(5_000, timeoutMs));
  }
  return stage.meter.take();
}

export function readCanvasInfo(page: {
  querySelector(selector: "canvas"): HTMLCanvasElement | null;
}): CanvasInfo {
  const canvas = page.querySelector("canvas");
  let renderer = "";
  if (canvas) {
    const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
    if (gl) {
      const ext = gl.getExtension("WEBGL_debug_renderer_info");
      renderer = ext
        ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL))
        : String(gl.getParameter(gl.RENDERER));
    }
  }
  return {
    width: canvas?.width ?? 0,
    height: canvas?.height ?? 0,
    cssWidth: canvas?.clientWidth ?? 0,
    cssHeight: canvas?.clientHeight ?? 0,
    renderer,
  };
}
