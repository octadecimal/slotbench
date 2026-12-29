import { slidingMinInWindow } from "mechanaria-engine-core/systems/clock";
import type { PageStage } from "mechanaria-engine-frontend/systems/stage";

export interface FpsOverlayOptions {
  readonly page: Document;
  readonly stage: PageStage;
}

/**
 * Shows live stage draws per second, lowest sliding 500 ms window so far (wherever it
 * begins), and current sharpness when `?fps` is in the URL.
 */
export function startFpsOverlay({
  page,
  stage,
}: FpsOverlayOptions): () => void {
  const box = page.createElement("div");
  box.id = "mechanaria-fps";
  box.style.cssText =
    "position:fixed;left:50%;bottom:calc(env(safe-area-inset-bottom,0px) + 4px);transform:translateX(-50%);z-index:50;font:600 12px/1.4 system-ui,sans-serif;color:#fff;background:rgba(11,15,20,0.82);padding:2px 9px;border-radius:9px;pointer-events:none;white-space:nowrap";
  const limitSuffix =
    stage.maxFrameRate !== undefined ? `, limit ${stage.maxFrameRate}` : "";
  box.textContent = `... fps, lowest ..., sharpness ${stage.sharpness().toFixed(2)}${limitSuffix}`;
  page.body.appendChild(box);

  let stretchStart = 0;
  let stretchDraws: number[] = [];
  let lowestHalfSec = Number.POSITIVE_INFINITY;
  let lastPaint = 0;

  const updateLowest = (endMs: number) => {
    if (stretchStart === 0 || endMs - stretchStart < 500) return;
    const minDraws = slidingMinInWindow(stretchDraws, stretchStart, endMs, 500);
    if (minDraws !== undefined && minDraws * 2 < lowestHalfSec) {
      lowestHalfSec = minDraws * 2;
    }
  };

  const stopMoving = stage.meter.subscribeMoving((isMoving, atMs) => {
    if (isMoving) {
      stretchStart = atMs;
      stretchDraws = [];
    } else {
      updateLowest(atMs);
      stretchStart = 0;
      stretchDraws = [];
    }
  });

  const stopFrame = stage.meter.subscribeFrame((sample) => {
    if (stretchStart === 0) stretchStart = sample.startMs;
    if (sample.drawn) stretchDraws.push(sample.startMs);
    const now = sample.endMs;
    if (now - stretchStart < 500) return;
    if (lastPaint > 0 && now - lastPaint < 150) return;
    lastPaint = now;

    // Live fps over the trailing 500 ms window.
    const cutoff = now - 500;
    let recent = 0;
    for (let i = stretchDraws.length - 1; i >= 0; i--) {
      if (stretchDraws[i]! < cutoff) break;
      recent++;
    }
    const currentFps = recent * 2;
    updateLowest(now);
    const lowText =
      lowestHalfSec === Number.POSITIVE_INFINITY
        ? "..."
        : String(lowestHalfSec);
    box.textContent = `${currentFps} fps, lowest ${lowText}, sharpness ${stage.sharpness().toFixed(2)}${limitSuffix}`;
  });

  return () => {
    stopFrame();
    stopMoving();
    box.remove();
  };
}
