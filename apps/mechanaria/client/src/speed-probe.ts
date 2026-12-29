import type { ModelReader } from "mechanaria-engine-core/contract";
import type { MeterSnapshot } from "mechanaria-engine-core/systems/clock";
import type { PageStage } from "mechanaria-engine-frontend/systems/stage";
import {
  measureScreenRate,
  playMoment,
  readCanvasInfo,
  runOneRound,
  waitForIdle,
  type CanvasInfo,
  type SpinWindow,
} from "./speed-runner.ts";

export interface SpeedProbeApi {
  readonly lifecycle: () => string;
  readonly waitForIdle: (timeoutMs: number) => Promise<void>;
  readonly resetMeter: () => void;
  readonly snapshotMeter: () => MeterSnapshot;
  readonly takeMeter: () => MeterSnapshot;
  readonly playRound: (
    timeoutMs: number,
    options?: {
      readonly waitForStillAfter?: boolean;
      readonly resetBefore?: boolean;
      readonly movingAtRest?: boolean;
    },
  ) => Promise<MeterSnapshot>;
  readonly measureRest: (durationMs: number) => Promise<MeterSnapshot>;
  readonly measureContinuousRest: (durationMs: number) => Promise<{
    readonly frames: number;
    readonly elapsedMs: number;
    readonly fps: number;
    readonly width: number;
    readonly height: number;
  }>;
  readonly playContinuousRound: (timeoutMs: number) => Promise<{
    readonly drawTimes: readonly number[];
    readonly startMs: number;
    readonly endMs: number;
    readonly width: number;
    readonly height: number;
  }>;
  readonly sharpness: () => number;
  readonly maxFrameRate: () => number | undefined;
  readonly setSharpnessLocked: (locked: boolean) => void;
  readonly setCheckMomentRetry: (momentIndex: number | undefined) => void;
  readonly canvasInfo: () => CanvasInfo;
  readonly measureRaf: (durationMs: number) => Promise<number>;
}

declare global {
  interface Window {
    __mechanariaSpeedProbe?: SpeedProbeApi;
  }
}

export type ProbeStage = Pick<
  PageStage,
  "meter" | "draw" | "sharpness" | "maxFrameRate" | "setSharpnessLocked"
>;

export interface ProbeDocument {
  readonly defaultView:
    | (SpinWindow & {
        __mechanariaSpeedProbe?: SpeedProbeApi;
      })
    | null;
  querySelector(selector: "canvas"): HTMLCanvasElement | null;
}

/**
 * Lazy-loaded measurement hook for the `speed-check` command (`?speed-probe`).
 * Never loaded during normal play.
 */
export function attachSpeedProbe({
  page,
  model,
  stage,
  setCheckMomentRetry = () => {},
}: {
  readonly page: ProbeDocument;
  readonly model: ModelReader;
  readonly stage: ProbeStage;
  readonly setCheckMomentRetry?: (momentIndex: number | undefined) => void;
}): () => void {
  const win = page.defaultView;
  if (!win) return () => {};
  const stopRecord = stage.meter.record();

  const api: SpeedProbeApi = {
    lifecycle: () => model.read("lifecycle") as string,
    waitForIdle: (timeoutMs) => waitForIdle(model, timeoutMs),
    resetMeter: () => stage.meter.reset(),
    snapshotMeter: () => stage.meter.snapshot(),
    takeMeter: () => stage.meter.take(),
    playRound: (timeoutMs, options) =>
      playMoment({
        win,
        model,
        stage,
        timeoutMs,
        waitForStillAfter: options?.waitForStillAfter ?? true,
        resetBefore: options?.resetBefore ?? false,
        movingAtRest: options?.movingAtRest ?? false,
      }),
    async measureRest(durationMs) {
      await waitForIdle(model, 10_000);
      stage.meter.reset();
      await new Promise<void>((resolve) => setTimeout(resolve, durationMs));
      return stage.meter.take();
    },
    async measureContinuousRest(durationMs) {
      await waitForIdle(model, 10_000);
      stage.draw();
      let frames = 0;
      let width = 0;
      let height = 0;
      const canvas = page.querySelector("canvas");
      const start = performance.now();
      const end = await new Promise<number>((resolve) => {
        const tick = () => {
          stage.draw();
          frames++;
          if (canvas) {
            width = canvas.width;
            height = canvas.height;
          }
          const now = performance.now();
          if (now - start >= durationMs) resolve(now);
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      const elapsedMs = Math.max(1, end - start);
      return {
        frames,
        elapsedMs,
        fps: (frames * 1000) / elapsedMs,
        width,
        height,
      };
    },
    async playContinuousRound(timeoutMs) {
      await waitForIdle(model, timeoutMs);
      const drawTimes: number[] = [];
      const canvas = page.querySelector("canvas");
      let width = canvas?.width ?? 0;
      let height = canvas?.height ?? 0;
      let running = true;
      // Track animation frame sequence so at most ONE picture is ever counted per
      // browser animation frame, even when a clip is already moving at the start or
      // movement starts/stops mid-frame.
      let frameSeq = 0;
      let lastCountedSeq = -1;
      const recordOnceForFrame = (atMs: number) => {
        if (lastCountedSeq === frameSeq) return;
        lastCountedSeq = frameSeq;
        drawTimes.push(atMs);
        if (canvas) {
          width = canvas.width;
          height = canvas.height;
        }
      };
      const unsubFrame = stage.meter.subscribeFrame((sample) => {
        if (sample.drawn) recordOnceForFrame(sample.endMs);
      });
      const startMs = performance.timeOrigin + performance.now();
      const pump = () => {
        if (!running) return;
        frameSeq++;
        // Read the meter's present moving state directly instead of waiting for a change.
        if (!stage.meter.isMoving() && lastCountedSeq !== frameSeq) {
          stage.draw();
          recordOnceForFrame(performance.timeOrigin + performance.now());
        }
        requestAnimationFrame(pump);
      };
      requestAnimationFrame(pump);
      try {
        await runOneRound(win, model, timeoutMs);
      } finally {
        running = false;
        unsubFrame();
      }
      const endMs = performance.timeOrigin + performance.now();
      drawTimes.sort((a, b) => a - b);
      return { drawTimes, startMs, endMs, width, height };
    },
    sharpness: () => stage.sharpness(),
    maxFrameRate: () => stage.maxFrameRate,
    setSharpnessLocked: (locked) => stage.setSharpnessLocked(locked),
    setCheckMomentRetry,
    canvasInfo: () => readCanvasInfo(page),
    measureRaf: (durationMs) => measureScreenRate(durationMs),
  };

  win.__mechanariaSpeedProbe = api;
  return () => {
    stopRecord();
    delete win.__mechanariaSpeedProbe;
  };
}
