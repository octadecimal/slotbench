import type { ModelReader } from "mechanaria-engine-core/contract";
import type { PageStage } from "mechanaria-engine-frontend/systems/stage";

export interface FpsOverlayOptions {
  readonly page: Document;
  readonly model: ModelReader;
  readonly stage: PageStage;
  readonly onDraw: (listener: (now: number) => void) => () => void;
}

/** Shows live stage draws per second, lowest half-second, and sharpness when `?fps` is set. */
export function startFpsOverlay({
  page,
  model,
  stage,
  onDraw,
}: FpsOverlayOptions): () => void {
  const box = page.createElement("div");
  box.id = "mechanaria-fps";
  box.style.cssText =
    "position:fixed;left:50%;bottom:calc(env(safe-area-inset-bottom,0px) + 4px);transform:translateX(-50%);z-index:50;font:600 12px/1.4 system-ui,sans-serif;color:#fff;background:rgba(11,15,20,0.82);padding:2px 9px;border-radius:9px;pointer-events:none;white-space:nowrap";
  box.textContent = `... fps, lowest ..., sharpness ${stage.sharpness().toFixed(2)}`;
  page.body.appendChild(box);

  let windowStart = 0;
  let lastDraw = 0;
  let count = 0;
  let lowest = Number.POSITIVE_INFINITY;
  let currentFps = 0;

  const stopDraw = onDraw((now) => {
    if (model.read("lifecycle") === "idle") {
      windowStart = 0;
      lastDraw = 0;
      count = 0;
      return;
    }
    if (lastDraw > 0 && now - lastDraw > 250) {
      windowStart = now;
      lastDraw = now;
      count = 1;
      return;
    }
    lastDraw = now;
    if (windowStart === 0) {
      windowStart = now;
      count = 1;
      return;
    }
    count++;
    const elapsed = now - windowStart;
    if (elapsed >= 500) {
      currentFps = Math.round((count * 1000) / elapsed);
      if (currentFps < lowest) lowest = currentFps;
      box.textContent = `${currentFps} fps, lowest ${lowest === Number.POSITIVE_INFINITY ? "..." : lowest}, sharpness ${stage.sharpness().toFixed(2)}`;
      windowStart = now;
      count = 0;
    }
  });

  return () => {
    stopDraw();
    box.remove();
  };
}
