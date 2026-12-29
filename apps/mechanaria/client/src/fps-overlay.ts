import {
  measureMovement,
  type FrameSample,
} from "mechanaria-engine-core/systems/clock";
import type { PageStage } from "mechanaria-engine-frontend/systems/stage";
import { measureScreenRate } from "./speed-runner.ts";

export interface FpsOverlayElement {
  id: string;
  readonly style: { cssText: string };
  textContent: string | null;
  remove(): void;
}

export type FpsOverlayStage = Pick<
  PageStage,
  "meter" | "sharpness" | "maxFrameRate"
>;

export interface FpsOverlayOptions {
  readonly page: Document;
  readonly stage: FpsOverlayStage;
}

/**
 * Shows live stage draws per second, lowest sliding 500 ms window (including short
 * stretches and drops right before movement ends, via the shared `measureMovement`),
 * and current sharpness when `?fps` is in the URL.
 */
export function startFpsOverlay({
  page,
  stage,
}: FpsOverlayOptions): () => void {
  const box = page.createElement("div");
  page.body.appendChild(box);
  return attachFpsOverlay({ box, stage });
}

/** Attaches the live `?fps` meter logic to an already-mounted box element. */
export function attachFpsOverlay({
  box,
  stage,
}: {
  readonly box: FpsOverlayElement;
  readonly stage: FpsOverlayStage;
}): () => void {
  box.id = "mechanaria-fps";
  box.style.cssText =
    "position:fixed;left:50%;bottom:calc(env(safe-area-inset-bottom,0px) + 4px);transform:translateX(-50%);z-index:50;font:600 12px/1.4 system-ui,sans-serif;color:#fff;background:rgba(11,15,20,0.82);padding:2px 9px;border-radius:9px;pointer-events:none;white-space:nowrap";
  const limitSuffix =
    stage.maxFrameRate !== undefined ? `, limit ${stage.maxFrameRate}` : "";
  const targetFps =
    stage.maxFrameRate !== undefined ? Math.min(60, stage.maxFrameRate) : 60;
  box.textContent = `... fps, lowest ..., sharpness ${stage.sharpness().toFixed(2)}${limitSuffix}`;

  let stopped = false;
  let screenFps = Math.max(60, targetFps);
  const doc = typeof document !== "undefined" ? document : undefined;
  let retryOnVisible: (() => void) | undefined;
  const sampleScreenRate = () => {
    void measureScreenRate(1000).then(
      (rate) => {
        if (!stopped && rate > 0) screenFps = rate;
      },
      () => {
        if (stopped || !doc) return;
        retryOnVisible = () => {
          if (stopped || doc.hidden) return;
          doc.removeEventListener("visibilitychange", retryOnVisible!);
          retryOnVisible = undefined;
          sampleScreenRate();
        };
        doc.addEventListener("visibilitychange", retryOnVisible);
      },
    );
  };
  sampleScreenRate();

  let stretchStart = 0;
  let stretchFrames: FrameSample[] = [];
  let lowestFps = Number.POSITIVE_INFINITY;
  let lastLiveFps: number | undefined;
  let lastPaint = 0;

  const paint = () => {
    const liveText = lastLiveFps === undefined ? "..." : String(lastLiveFps);
    const lowText =
      lowestFps === Number.POSITIVE_INFINITY ? "..." : String(lowestFps);
    box.textContent = `${liveText} fps, lowest ${lowText}, sharpness ${stage.sharpness().toFixed(2)}${limitSuffix}`;
  };

  const evaluateStretch = (endMs: number) => {
    if (stretchStart === 0 || endMs <= stretchStart) return;
    const dueFps =
      stage.maxFrameRate !== undefined
        ? Math.min(screenFps, stage.maxFrameRate)
        : screenFps;
    const summary = measureMovement(
      [{ startMs: stretchStart, endMs, frames: stretchFrames }],
      {
        windowMs: 500,
        targetFps,
        dueFps,
        browserFps: Math.max(screenFps, targetFps),
        allowedMissed: screenFps <= 63 ? 1 : 0,
      },
    );
    if (summary.durationMs > 0 && !summary.disturbed) {
      const rounded = Math.round(summary.worstWindowFps);
      if (rounded < lowestFps) lowestFps = rounded;
    }
  };

  const stopMoving = stage.meter.subscribeMoving((isMoving, atMs) => {
    if (isMoving) {
      stretchStart = atMs;
      stretchFrames = [];
    } else {
      evaluateStretch(atMs);
      stretchStart = 0;
      stretchFrames = [];
      paint();
    }
  });

  const stopFrame = stage.meter.subscribeFrame((sample) => {
    if (stretchStart === 0) stretchStart = sample.startMs;
    stretchFrames.push(sample);
    const now = sample.endMs;
    if (now - stretchStart < 500) return;
    if (lastPaint > 0 && now - lastPaint < 150) return;
    lastPaint = now;

    // Live fps over the trailing 500 ms window.
    const cutoff = now - 500;
    let recent = 0;
    for (let i = stretchFrames.length - 1; i >= 0; i--) {
      const f = stretchFrames[i]!;
      if (f.startMs < cutoff) break;
      if (f.drawn) recent++;
    }
    lastLiveFps = recent * 2;
    evaluateStretch(now);
    paint();
  });

  return () => {
    stopped = true;
    if (retryOnVisible && doc) {
      doc.removeEventListener("visibilitychange", retryOnVisible);
      retryOnVisible = undefined;
    }
    stopFrame();
    stopMoving();
    box.remove();
  };
}
