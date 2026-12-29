import type { ModelReader } from "mechanaria-engine-core/contract";
import {
  checkGameFingerprint,
  type CheckPlan,
} from "mechanaria-engine-core/wire";
import {
  measureMovement,
  type PageStage,
} from "mechanaria-engine-frontend/systems/stage";

export interface CheckOverlayOptions {
  readonly page: Document;
  readonly model: ModelReader;
  readonly stage: PageStage;
}

const waitMs = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

async function measureScreenRate(): Promise<number> {
  return await new Promise<number>((resolve) => {
    let frames = 0;
    const start = performance.now();
    const tick = (now: number) => {
      frames++;
      if (now - start >= 1000) {
        resolve((frames * 1000) / (now - start));
      } else {
        requestAnimationFrame(tick);
      }
    };
    requestAnimationFrame(tick);
  });
}

async function fetchCheckPlan(base: string): Promise<CheckPlan | undefined> {
  const response = await fetch(new URL("./api/game", base));
  if (!response.ok) return undefined;
  const parsed = checkGameFingerprint(await response.json());
  if (!parsed.ok) return undefined;
  return parsed.value.check;
}

/**
 * Runs the `?check` sequence on the page and displays a phone-readable report.
 * Refuses to spin unless the answering side advertises recorded check rounds on `/api/game`.
 */
export function startCheckOverlay({
  page,
  model,
  stage,
}: CheckOverlayOptions): () => void {
  const box = page.createElement("div");
  box.id = "mechanaria-check-result";
  box.setAttribute("role", "status");
  box.style.cssText =
    "position:fixed;left:12px;right:12px;bottom:calc(env(safe-area-inset-bottom,0px) + 12px);z-index:60;font:600 13px/1.45 system-ui,sans-serif;color:#fff;background:rgba(11,15,20,0.94);border:1px solid rgba(255,255,255,0.22);padding:10px 14px;border-radius:10px;pointer-events:none;white-space:pre-wrap";
  box.textContent = "Checking server...";
  page.body.appendChild(box);

  let cancelled = false;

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
    new Promise<void>((resolve, reject) => {
      let leftIdle = model.read("lifecycle") !== "idle";
      const timer = setTimeout(() => {
        unsub();
        reject(new Error("Round did not finish in time."));
      }, 20_000);
      const unsub = model.subscribe(["lifecycle"], () => {
        const value = model.read("lifecycle");
        if (value !== "idle") leftIdle = true;
        else if (leftIdle) {
          clearTimeout(timer);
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
    let plan: CheckPlan | undefined;
    try {
      plan = await fetchCheckPlan(page.baseURI);
    } catch (error) {
      if (!cancelled) {
        box.textContent = `Check refused: could not verify server (${error instanceof Error ? error.message : String(error)}).`;
      }
      return;
    }
    if (cancelled) return;
    if (!plan) {
      box.textContent =
        "Check refused: this server does not hand out recorded rounds (start with --check). No bets were placed.";
      return;
    }

    await waitForIdle();
    if (cancelled) return;

    box.textContent = "Measuring screen rate...";
    const screenFps = await measureScreenRate();
    if (cancelled) return;

    const win = page.defaultView;
    const layout =
      win && win.innerHeight > win.innerWidth ? "portrait" : "landscape";
    const startSharpness = stage.sharpness();
    const minAllowedHalfSec = screenFps <= 63 ? 29 : 30;
    const targetFps = Math.min(60, Math.round(screenFps));

    box.textContent = "Running check: rest (5s)...";
    stage.meter.reset();
    await waitMs(5000);
    if (cancelled) return;
    const restDraws = stage.meter.snapshot().restDraws;

    const lines: string[] = [];
    let slowestDraws = Number.POSITIVE_INFINITY;
    let slowestMoment = "none";

    for (const { name } of plan.moments) {
      if (cancelled) return;
      box.textContent = `Running check: ${name}...`;
      stage.meter.reset();
      const done = waitForRoundEnd();
      triggerSpin();
      try {
        await done;
      } catch (error) {
        if (!cancelled) {
          box.textContent = `Check error in ${name}: ${error instanceof Error ? error.message : String(error)}`;
        }
        return;
      }
      const snap = stage.meter.snapshot();
      const summary = measureMovement(snap.stretches, {
        windowMs: 500,
        targetFps,
        browserFps: screenFps,
      });
      lines.push(
        `${name}: ${summary.worstWindowDraws}/0.5s (${Math.round(summary.worstWindowFps)} fps, ${summary.drawnCount}/${summary.expectedCount} drawn)`,
      );
      if (summary.worstWindowDraws < slowestDraws) {
        slowestDraws = summary.worstWindowDraws;
        slowestMoment = name;
      }
      await waitMs(150);
    }

    if (cancelled) return;
    for (const { name, reason } of plan.omitted) {
      lines.push(`${name}: left out (${reason})`);
    }
    const endSharpness = stage.sharpness();
    const passed =
      slowestDraws !== Number.POSITIVE_INFINITY &&
      slowestDraws >= minAllowedHalfSec &&
      endSharpness >= startSharpness - 1e-4;
    const verdict = passed ? "passed" : "too slow";
    const slowestText =
      slowestDraws === Number.POSITIVE_INFINITY
        ? "n/a"
        : `${slowestDraws}/0.5s (${slowestDraws * 2} fps) in ${slowestMoment}`;

    box.textContent = [
      `Check ${verdict} (${layout}, screen ${Math.round(screenFps)} Hz)`,
      ...lines,
      `Slowest: ${slowestText}`,
      `Rest: ${restDraws} draws/5s | Sharpness: ${startSharpness.toFixed(2)} -> ${endSharpness.toFixed(2)}`,
    ].join("\n");
  })();

  return () => {
    cancelled = true;
    box.remove();
  };
}
