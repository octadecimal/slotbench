import { createFrameMeter } from "mechanaria-engine-core/systems/clock";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  attachFpsOverlay,
  type FpsOverlayElement,
  type FpsOverlayStage,
} from "./fps-overlay.ts";

function fakeBox(): FpsOverlayElement {
  return {
    id: "",
    style: { cssText: "" },
    textContent: "",
    remove() {},
  };
}

function fakeStage(
  meter: ReturnType<typeof createFrameMeter>,
  maxFrameRate?: number,
): FpsOverlayStage {
  return {
    meter,
    sharpness: () => 1.5,
    maxFrameRate,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fps-overlay (Fault 5)", () => {
  it("reports short slow stretch (400 ms at half rate after 2 s smooth) as lowest 36", () => {
    let now = 1000;
    const meter = createFrameMeter(() => now);
    const box = fakeBox();
    vi.stubGlobal("requestAnimationFrame", () => 1);
    const stop = attachFpsOverlay({
      box,
      stage: fakeStage(meter),
    });

    // Stretch 1: 2 s smooth at 60 fps
    meter.onMovingChange(true, now);
    for (let i = 0; i < 120; i++) {
      meter.onStageDraw();
      meter.onClockFrame({ startMs: now, endMs: now + 3, moving: true });
      now += 1000 / 60;
    }
    meter.onMovingChange(false, now);

    // Pause at rest
    now += 500;

    // Stretch 2: 400 ms at half rate (12 drawn out of 24 due -> 12 missed -> equiv 18/0.5s -> 36 fps)
    meter.onMovingChange(true, now);
    for (let i = 0; i < 24; i++) {
      if (i % 2 === 0) meter.onStageDraw();
      meter.onClockFrame({ startMs: now, endMs: now + 3, moving: true });
      now += 1000 / 60;
    }
    meter.onMovingChange(false, now);

    expect(box.textContent).toContain("lowest 36");
    stop();
  });

  it("captures a drop right before movement ends (within the repaint throttle window)", () => {
    let now = 1000;
    const meter = createFrameMeter(() => now);
    const box = fakeBox();
    vi.stubGlobal("requestAnimationFrame", () => 1);
    const stop = attachFpsOverlay({
      box,
      stage: fakeStage(meter),
    });

    // 600 ms smooth (triggers paint at ~500 ms)
    meter.onMovingChange(true, now);
    for (let i = 0; i < 36; i++) {
      meter.onStageDraw();
      meter.onClockFrame({ startMs: now, endMs: now + 3, moving: true });
      now += 1000 / 60;
    }
    // Final 120 ms right before movement ends draws 0 frames (7 due frames missed!)
    // Because 120 ms < 150 ms repaint throttle, subscribeFrame won't repaint before move ends.
    for (let i = 0; i < 7; i++) {
      meter.onClockFrame({ startMs: now, endMs: now + 3, moving: true });
      now += 1000 / 60;
    }
    meter.onMovingChange(false, now);

    // Lowest in trailing 500 ms has ~23 draws -> ~46 fps (definitely well under 58!)
    const match = /lowest (\d+)/.exec(box.textContent ?? "");
    expect(match).not.toBeNull();
    expect(Number(match![1])).toBeLessThanOrEqual(48);
    stop();
  });
});
