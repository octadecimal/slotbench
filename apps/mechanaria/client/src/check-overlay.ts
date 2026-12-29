import type { Game } from "mechanaria-engine-core/document";
import type { ModelReader } from "mechanaria-engine-core/contract";
import type { PageStage } from "mechanaria-engine-frontend/systems/stage";

export interface CheckOverlayOptions {
  readonly page: Document;
  readonly game: Game;
  readonly model: ModelReader;
  readonly stage: PageStage;
  readonly onDraw: (listener: (now: number) => void) => () => void;
}

const waitMs = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

function slowestHalfSecond(draws: readonly number[]): number | undefined {
  if (draws.length === 0) return undefined;
  let minCount = Number.POSITIVE_INFINITY;
  let j = 0;
  const first = draws[0]!;
  const last = draws[draws.length - 1]!;
  if (last - first < 500)
    return Math.round((draws.length * 1000) / Math.max(1, last - first));
  for (let i = 0; i < draws.length; i++) {
    const start = draws[i]!;
    if (start + 500 > last) break;
    while (j < draws.length && draws[j]! < start + 500) j++;
    const count = j - i;
    if (count < minCount) minCount = count;
  }
  return minCount === Number.POSITIVE_INFINITY ? undefined : minCount * 2;
}

/** Runs the `?check` sequence on the page and shows the result as plain text. */
export function startCheckOverlay({
  page,
  game,
  model,
  stage,
  onDraw,
}: CheckOverlayOptions): () => void {
  const box = page.createElement("div");
  box.id = "mechanaria-check-result";
  box.setAttribute("role", "status");
  box.style.cssText =
    "position:fixed;left:12px;right:12px;bottom:calc(env(safe-area-inset-bottom,0px) + 12px);z-index:60;font:600 13px/1.45 system-ui,sans-serif;color:#fff;background:rgba(11,15,20,0.92);border:1px solid rgba(255,255,255,0.2);padding:10px 14px;border-radius:10px;pointer-events:none;white-space:pre-wrap";
  box.textContent = "Running check...";
  page.body.appendChild(box);

  let cancelled = false;
  let activeDraws: number[] = [];
  let recording = false;

  const stopDraw = onDraw((now) => {
    if (recording) activeDraws.push(now);
  });

  const waitForIdle = () =>
    new Promise<void>((resolve) => {
      if (model.read("lifecycle") === "idle") {
        resolve();
        return;
      }
      const unsub = model.subscribe(["lifecycle"], () => {
        if (model.read("lifecycle") === "idle") {
          unsub();
          resolve();
        }
      });
    });

  const waitForRoundEnd = () =>
    new Promise<void>((resolve) => {
      let leftIdle = model.read("lifecycle") !== "idle";
      const unsub = model.subscribe(["lifecycle"], () => {
        const value = model.read("lifecycle");
        if (value !== "idle") leftIdle = true;
        else if (leftIdle) {
          unsub();
          resolve();
        }
      });
    });

  const triggerSpin = () => {
    const win = page.defaultView;
    if (!win) return;
    win.dispatchEvent(
      new win.KeyboardEvent("keydown", {
        key: " ",
        code: "Space",
        bubbles: true,
      }),
    );
  };

  void (async () => {
    await waitForIdle();
    if (cancelled) return;
    const startSharpness = stage.sharpness();

    // 1. 5 seconds at rest
    activeDraws = [];
    recording = true;
    await waitMs(5000);
    recording = false;
    const restDraws = activeDraws.length;
    if (cancelled) return;

    const hasSpecial = "specialWin" in (game.text["en"] ?? {});
    const moments = [
      "spin",
      "big-win",
      ...(hasSpecial ? ["special-win"] : []),
      "next-spin",
    ];

    let slowestFps = Number.POSITIVE_INFINITY;
    let slowestMoment = "none";

    for (const moment of moments) {
      if (cancelled) return;
      box.textContent = `Running check: ${moment}...`;
      activeDraws = [];
      recording = true;
      const done = waitForRoundEnd();
      triggerSpin();
      await done;
      recording = false;
      const fps = slowestHalfSecond(activeDraws);
      if (fps !== undefined && fps < slowestFps) {
        slowestFps = fps;
        slowestMoment = moment;
      }
      await waitMs(150);
    }

    if (cancelled) return;
    const endSharpness = stage.sharpness();
    const slowestText =
      slowestFps === Number.POSITIVE_INFINITY ? "n/a" : `${slowestFps} fps`;
    box.textContent = `Check complete: slowest ${slowestText} in ${slowestMoment}, rest ${restDraws} draws/5s, sharpness ${startSharpness.toFixed(2)} -> ${endSharpness.toFixed(2)}`;
  })();

  return () => {
    cancelled = true;
    stopDraw();
    box.remove();
  };
}
