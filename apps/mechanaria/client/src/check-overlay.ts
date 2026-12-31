import type { ModelReader } from "mechanaria-engine-core/contract";
import {
  measureMovement,
  type MeterSnapshot,
} from "mechanaria-engine-core/systems/clock";
import {
  checkGameFingerprint,
  type CheckPlan,
} from "mechanaria-engine-core/wire";
import type { PageStage } from "mechanaria-engine-frontend/systems/stage";
import {
  measureScreenRate,
  playGameHref,
  playMoment,
  ScreenRateError,
  StillMovingError,
  waitForIdle,
} from "./speed-runner.ts";

export interface CheckOverlayOptions {
  readonly page: Document;
  readonly model: ModelReader;
  readonly stage: PageStage;
  readonly setCheckRound?: (roundName: string | undefined) => void;
  readonly triggerSpin?: () => void;
  readonly fetchPlan?: () => Promise<CheckPlan | undefined>;
  readonly onCheckUnsupported?: (
    listener: (error: Error) => void,
  ) => () => void;
}

const waitMs = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

async function fetchCheckPlan(base: string): Promise<CheckPlan | undefined> {
  const response = await fetch(new URL("./api/check/plan", base));
  if (!response.ok) return undefined;
  const parsed = checkGameFingerprint(await response.json());
  if (!parsed.ok) return undefined;
  return parsed.value.check;
}

/**
 * Runs the `?check` sequence on the page and displays a phone-readable report.
 * Talks exclusively to `/api/check/*` so it can never place a bet on a server without `--check`.
 */
export function startCheckOverlay({
  page,
  model,
  stage,
  setCheckRound = () => {},
  triggerSpin,
  fetchPlan,
  onCheckUnsupported,
}: CheckOverlayOptions): () => void {
  const box = page.createElement("div");
  box.id = "mechanaria-check-result";
  box.className = "mechanaria-check-result";
  box.setAttribute("role", "status");
  box.textContent = "Checking server...";
  page.body.appendChild(box);

  let cancelled = false;
  let unsupportedError: Error | undefined;
  const stopRecord = stage.meter.record();

  const showFinal = (text: string) => {
    if (cancelled) return;
    box.textContent = "";
    const body = page.createElement("div");
    body.className = "mechanaria-check-body";
    body.textContent = text;
    const footer = page.createElement("div");
    footer.className = "mechanaria-check-footer";
    footer.append("This page only checks the speed. ");
    const link = page.createElement("a");
    link.className = "mechanaria-check-play-link";
    link.href = playGameHref(page.defaultView?.location.href ?? page.baseURI);
    link.textContent = "Play the game";
    footer.append(link);
    box.append(body, footer);
  };

  let rejectUnsupported: ((error: Error) => void) | undefined;
  const unsupportedPromise = new Promise<never>((_, reject) => {
    rejectUnsupported = reject;
  });
  // Avoid unhandled rejection if the check completes cleanly without hitting 404.
  unsupportedPromise.catch(() => {});

  const stopUnsupported = onCheckUnsupported?.((error) => {
    unsupportedError = error;
    showFinal(`Check refused: ${error.message}`);
    rejectUnsupported?.(error);
  });

  const raceUnsupported = <T>(work: Promise<T>): Promise<T> =>
    unsupportedError
      ? Promise.reject(unsupportedError)
      : Promise.race([work, unsupportedPromise]);

  void (async () => {
    let plan: CheckPlan | undefined;
    try {
      plan = await raceUnsupported(
        fetchPlan ? fetchPlan() : fetchCheckPlan(page.baseURI),
      );
    } catch (error) {
      if (!cancelled) {
        const message = error instanceof Error ? error.message : String(error);
        showFinal(
          message.includes("No bets were placed")
            ? `Check refused: ${message}`
            : `Check refused: could not verify server (${message}).`,
        );
      }
      return;
    }
    if (cancelled || unsupportedError) return;
    if (!plan) {
      showFinal(
        "Check refused: this server does not hand out recorded rounds (start with --check). No bets were placed.",
      );
      return;
    }

    const win = page.defaultView;
    if (!win) return;

    try {
      await raceUnsupported(waitForIdle(model, 15_000));
    } catch (error) {
      if (!cancelled && !unsupportedError) {
        showFinal(
          `Check refused: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return;
    }
    if (cancelled || unsupportedError) return;

    const layout = win.innerHeight > win.innerWidth ? "portrait" : "landscape";
    box.textContent = "Measuring screen rate...";
    let screenFps: number;
    try {
      screenFps = await raceUnsupported(measureScreenRate(1000));
    } catch (error) {
      if (!cancelled && !unsupportedError) {
        const detail = error instanceof Error ? error.message : String(error);
        showFinal(
          error instanceof ScreenRateError
            ? `Check no judgement (${layout}): ${detail}`
            : `Check error: ${detail}`,
        );
      }
      return;
    }
    if (cancelled || unsupportedError) return;
    const startSharpness = stage.sharpness();
    const targetFps =
      stage.maxFrameRate !== undefined ? Math.min(60, stage.maxFrameRate) : 60;
    const dueFps =
      stage.maxFrameRate !== undefined
        ? Math.min(screenFps, stage.maxFrameRate)
        : screenFps;
    const allowedMissed = screenFps <= 63 ? 1 : 0;

    box.textContent = "Running check: rest (5s)...";
    let restSnap: MeterSnapshot = {
      stretches: [],
      restDraws: 0,
      totalDraws: 0,
      hiddenDuring: false,
    };
    let restDisturbed = false;
    let restFailed = false;
    let movingAtRest = false;
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (cancelled || unsupportedError) return;
      stage.meter.reset();
      await waitMs(5000);
      if (cancelled || unsupportedError) return;
      restSnap = stage.meter.take();
      movingAtRest = restSnap.stretches.length > 0;
      const restSummary = movingAtRest
        ? measureMovement(restSnap.stretches, {
            windowMs: 500,
            targetFps,
            dueFps,
            browserFps: screenFps,
            allowedMissed,
          })
        : undefined;
      restDisturbed = restSnap.hiddenDuring || Boolean(restSummary?.disturbed);
      restFailed =
        restSnap.restDraws > 0 ||
        (restSummary !== undefined && !restSummary.passed);
      if (!restDisturbed) break;
    }

    const lines: string[] = [];
    let slowestDraws = Number.POSITIVE_INFINITY;
    let slowestMoment = "none";
    let allMomentsPassed = !restFailed;
    let noJudgementReason: string | undefined = restDisturbed
      ? "rest window hidden or disturbed on all 3 attempts"
      : undefined;

    for (let i = 0; i < plan.moments.length; i++) {
      if (cancelled || unsupportedError) return;
      const { name, round } = plan.moments[i]!;
      const waitForStillAfter = plan.moments[i + 1]?.name !== "next-spin";
      box.textContent = `Running check: ${name}...`;

      let snap: MeterSnapshot = {
        stretches: [],
        restDraws: 0,
        totalDraws: 0,
        hiddenDuring: false,
      };
      let summary = measureMovement([], {
        windowMs: 500,
        targetFps,
        dueFps,
        browserFps: screenFps,
        allowedMissed,
      });
      let attempts = 0;

      for (let attempt = 1; attempt <= 3; attempt++) {
        attempts = attempt;
        if (attempt > 1) {
          stage.meter.reset();
        }
        setCheckRound(round);
        try {
          snap = await raceUnsupported(
            playMoment({
              win,
              model,
              stage,
              timeoutMs: 20_000,
              waitForStillAfter,
              resetBefore: false,
              movingAtRest,
              ...(triggerSpin !== undefined && { triggerSpin }),
            }),
          );
        } catch (error) {
          setCheckRound(undefined);
          if (!cancelled && !unsupportedError) {
            if (error instanceof StillMovingError) {
              showFinal(
                `Check no judgement (${layout}): ${name} — ${error.message}`,
              );
            } else {
              showFinal(
                `Check error in ${name}: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          }
          return;
        }
        setCheckRound(undefined);
        if (cancelled || unsupportedError) return;

        summary = measureMovement(snap.stretches, {
          windowMs: 500,
          targetFps,
          dueFps,
          browserFps: screenFps,
          allowedMissed,
        });
        if (!snap.hiddenDuring && !summary.disturbed) break;
      }

      const disturbedAll =
        (snap.hiddenDuring || summary.disturbed) && attempts >= 3;
      if (disturbedAll) {
        noJudgementReason ??= `${name} ${snap.hiddenDuring ? "hidden" : "disturbed"} on all 3 attempts`;
      }
      if (!summary.passed || disturbedAll) allMomentsPassed = false;
      lines.push(
        `${name}: ${summary.worstWindowDraws}/0.5s (${Math.round(summary.worstWindowFps)} fps, ${summary.drawnCount}/${summary.expectedCount} drawn)${disturbedAll ? " [no judgement x3]" : ""}`,
      );
      if (summary.worstWindowDraws < slowestDraws) {
        slowestDraws = summary.worstWindowDraws;
        slowestMoment = name;
      }
    }

    if (cancelled || unsupportedError) return;
    for (const { name, reason } of plan.omitted) {
      lines.push(`${name}: left out (${reason})`);
    }
    const endSharpness = stage.sharpness();
    const passed =
      noJudgementReason === undefined &&
      allMomentsPassed &&
      slowestDraws !== Number.POSITIVE_INFINITY &&
      endSharpness >= startSharpness - 1e-4;
    const verdict =
      noJudgementReason !== undefined
        ? "no judgement"
        : passed
          ? "passed"
          : "too slow";
    const slowestText =
      slowestDraws === Number.POSITIVE_INFINITY
        ? "n/a"
        : `${slowestDraws}/0.5s (${slowestDraws * 2} fps) in ${slowestMoment}`;

    showFinal(
      [
        `Check ${verdict} (${layout}, screen ${Math.round(screenFps)} Hz, target ${targetFps} fps)`,
        ...(noJudgementReason !== undefined
          ? [`Reason: ${noJudgementReason}`]
          : []),
        ...lines,
        `Slowest: ${slowestText}`,
        `Rest: ${restSnap.restDraws} draws/5s | Sharpness: ${startSharpness.toFixed(2)} -> ${endSharpness.toFixed(2)}`,
      ].join("\n"),
    );
  })();

  return () => {
    cancelled = true;
    setCheckRound(undefined);
    stopUnsupported?.();
    stopRecord();
    box.remove();
  };
}
