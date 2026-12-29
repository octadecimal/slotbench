import type { ModelReader } from "mechanaria-engine-core/contract";
import type {
  MeterSnapshot,
  PageStage,
} from "mechanaria-engine-frontend/systems/stage";

export interface SpeedProbeApi {
  readonly lifecycle: () => string;
  readonly waitForIdle: (timeoutMs: number) => Promise<void>;
  readonly resetMeter: () => void;
  readonly snapshotMeter: () => MeterSnapshot;
  readonly playRound: (timeoutMs: number) => Promise<MeterSnapshot>;
  readonly measureRest: (durationMs: number) => Promise<MeterSnapshot>;
  readonly measureContinuousRest: (
    durationMs: number,
  ) => Promise<{
    readonly frames: number;
    readonly elapsedMs: number;
    readonly fps: number;
  }>;
  readonly playContinuousRound: (timeoutMs: number) => Promise<{
    readonly drawTimes: readonly number[];
    readonly startMs: number;
    readonly endMs: number;
  }>;
  readonly sharpness: () => number;
  readonly canvasInfo: () => {
    readonly width: number;
    readonly height: number;
    readonly cssWidth: number;
    readonly cssHeight: number;
    readonly renderer: string;
  };
  readonly measureRaf: (durationMs: number) => Promise<number>;
}

declare global {
  interface Window {
    __mechanariaSpeedProbe?: SpeedProbeApi;
  }
}

function readRendererName(canvas: HTMLCanvasElement | null): string {
  if (!canvas) return "";
  const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
  if (!gl) return "";
  const ext = gl.getExtension("WEBGL_debug_renderer_info");
  return ext
    ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL))
    : String(gl.getParameter(gl.RENDERER));
}

/**
 * Lazy-loaded measurement hook for the `speed-check` command (`?speed-probe`).
 * Never loaded during normal play.
 */
export function attachSpeedProbe({
  page,
  model,
  stage,
}: {
  readonly page: Document;
  readonly model: ModelReader;
  readonly stage: PageStage;
}): () => void {
  const win = page.defaultView;
  if (!win) return () => {};

  const waitForIdle = (timeoutMs: number) =>
    new Promise<void>((resolve, reject) => {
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

  const triggerSpin = () => {
    win.dispatchEvent(
      new win.KeyboardEvent("keydown", {
        key: " ",
        code: "Space",
        bubbles: true,
      }),
    );
  };

  const runOneRound = (timeoutMs: number) =>
    new Promise<void>((resolve, reject) => {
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
              : `Round did not leave idle within ${timeoutMs} ms after Space.`,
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
      triggerSpin();
    });

  const api: SpeedProbeApi = {
    lifecycle: () => model.read("lifecycle") as string,
    waitForIdle,
    resetMeter: () => stage.meter.reset(),
    snapshotMeter: () => stage.meter.snapshot(),
    async playRound(timeoutMs) {
      await waitForIdle(timeoutMs);
      stage.meter.reset();
      await runOneRound(timeoutMs);
      return stage.meter.snapshot();
    },
    async measureRest(durationMs) {
      await waitForIdle(10_000);
      stage.meter.reset();
      await new Promise<void>((resolve) => setTimeout(resolve, durationMs));
      return stage.meter.snapshot();
    },
    async measureContinuousRest(durationMs) {
      await waitForIdle(10_000);
      // Warm up one render before timing.
      stage.draw();
      let frames = 0;
      const start = performance.now();
      const end = await new Promise<number>((resolve) => {
        const tick = () => {
          stage.draw();
          frames++;
          const now = performance.now();
          if (now - start >= durationMs) resolve(now);
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      const elapsedMs = Math.max(1, end - start);
      return { frames, elapsedMs, fps: (frames * 1000) / elapsedMs };
    },
    async playContinuousRound(timeoutMs) {
      await waitForIdle(timeoutMs);
      const drawTimes: number[] = [];
      let running = true;
      let isMoving = false;
      const unsubMoving = stage.meter.subscribeMoving((next) => {
        isMoving = next;
      });
      const unsubFrame = stage.meter.subscribeFrame((sample) => {
        if (sample.drawn) drawTimes.push(sample.endMs);
      });
      const startMs = performance.timeOrigin + performance.now();
      const pump = () => {
        if (!running) return;
        // During active movement, the clock already renders once per rAF.
        // Only force a render when the game is holding still so it never double-draws.
        if (!isMoving) {
          stage.draw();
          drawTimes.push(performance.timeOrigin + performance.now());
        }
        requestAnimationFrame(pump);
      };
      requestAnimationFrame(pump);
      try {
        await runOneRound(timeoutMs);
      } finally {
        running = false;
        unsubFrame();
        unsubMoving();
      }
      const endMs = performance.timeOrigin + performance.now();
      drawTimes.sort((a, b) => a - b);
      return { drawTimes, startMs, endMs };
    },
    sharpness: () => stage.sharpness(),
    canvasInfo() {
      const canvas = page.querySelector("canvas");
      return {
        width: canvas?.width ?? 0,
        height: canvas?.height ?? 0,
        cssWidth: canvas?.clientWidth ?? 0,
        cssHeight: canvas?.clientHeight ?? 0,
        renderer: readRendererName(canvas),
      };
    },
    measureRaf(durationMs) {
      return new Promise<number>((resolve) => {
        let frames = 0;
        const start = performance.now();
        const tick = (now: number) => {
          frames++;
          if (now - start >= durationMs) {
            resolve((frames * 1000) / (now - start));
          } else {
            requestAnimationFrame(tick);
          }
        };
        requestAnimationFrame(tick);
      });
    },
  };

  win.__mechanariaSpeedProbe = api;
  return () => {
    delete win.__mechanariaSpeedProbe;
  };
}
