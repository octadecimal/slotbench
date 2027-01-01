import type { ModelReader } from "mechanaria-engine-core/contract";
import type { RecordedRoundButton } from "mechanaria-engine-core/document";
import type { PageStage } from "mechanaria-engine-frontend/systems/stage";
import { fromPointer, giveKeysBack } from "./page-keys.ts";

export const ROUNDS_CSS = [
  "#ds-rounds{position:fixed;z-index:20;display:flex;flex-wrap:nowrap;align-items:center;gap:6px;padding:5px 6px;border-radius:13px;background:rgba(22,24,31,0.93);border:1px solid rgba(255,244,230,0.14);box-shadow:0 8px 22px rgba(0,0,0,0.48);font-family:system-ui,-apple-system,sans-serif;transition:opacity 0.35s ease;box-sizing:border-box}",
  "#ds-rounds.ds-rounds-col{flex-direction:column;align-items:stretch}",
  "#ds-rounds.ds-rounds-in-info{position:static;inset:auto;display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:12px 0 0;padding:10px 0 0;border:0;border-top:1px solid rgb(255 244 230 / 0.13);border-radius:0;background:transparent;box-shadow:none;opacity:1!important}",
  "#ds-rounds.ds-rounds-entering{opacity:0!important;pointer-events:none!important}",
  "#ds-rounds.ds-fs-faded{opacity:0.14}",
  ".ds-round-btn{height:40px;min-height:40px;padding:0 11px;border-radius:9px;border:1px solid rgba(255,244,230,0.2);background:rgba(255,244,230,0.09);color:#fff4e6;font:600 12.5px/1 system-ui,-apple-system,sans-serif;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;box-shadow:none;touch-action:manipulation;white-space:nowrap;transition:background 120ms ease,border-color 120ms ease,color 120ms ease,opacity 120ms ease}",
  ".ds-round-btn:hover:not(:disabled){background:rgba(255,244,230,0.16);border-color:rgba(255,244,230,0.34)}",
  ".ds-round-btn:focus-visible{outline:2px solid #ffd76a;outline-offset:1px}",
  ".ds-round-btn:disabled{opacity:0.48;cursor:default}",
  ".ds-round-btn.ds-round-active{background:rgba(28,74,98,0.75);border-color:rgba(103,220,255,0.75);color:#67dcff}",
  "@media (prefers-reduced-motion:reduce){#ds-rounds,.ds-round-btn{transition:none}}",
  "#ds-rounds[hidden],.ds-round-btn[hidden]{display:none!important}",
].join("");

export interface ElementRef {
  readonly scene: string;
  readonly element: string;
}

export interface PageRoundsOptions {
  readonly page: Document;
  readonly buttons: readonly RecordedRoundButton[];
  readonly model: ModelReader;
  readonly stage: PageStage;
  readonly backgroundRef?: ElementRef;
  readonly protectedRefs: readonly ElementRef[];
  readonly queueRound: (round: string) => void;
  readonly clearQueuedRound: () => void;
  readonly triggerSpin: () => void;
  readonly infoDialog?: HTMLDivElement;
  readonly closeInfoDialog?: (by: MouseEvent) => void;
  readonly disabled?: boolean;
  readonly blocked?: boolean;
  readonly initiallyHidden?: boolean;
}

export interface PageRounds {
  readonly show: () => void;
  readonly setBlocked: (blocked: boolean) => void;
  readonly layout: () => void;
  /** Called after the stage draws; re-lays out only if viewport or canvas size changed. */
  readonly onStageDraw: () => void;
  readonly stop: () => void;
}

interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

function injectRoundsStyle(page: Document) {
  if (page.getElementById("ds-rounds-style")) return;
  const style = page.createElement("style");
  style.id = "ds-rounds-style";
  style.textContent = ROUNDS_CSS;
  page.head.append(style);
}

function overlapArea(a: Box, b: Box): number {
  const w = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const h = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  return w * h;
}

function boxFromCorners(
  corners: readonly { readonly x: number; readonly y: number }[],
  offsetX = 0,
  offsetY = 0,
): Box | undefined {
  if (corners.length === 0) return undefined;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const pt of corners) {
    const x = pt.x + offsetX;
    const y = pt.y + offsetY;
    if (x < left) left = x;
    if (y < top) top = y;
    if (x > right) right = x;
    if (y > bottom) bottom = y;
  }
  if (!Number.isFinite(left)) return undefined;
  return { left, top, right, bottom };
}

function readSafeInsets(page: Document): {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
} {
  let probe = page.getElementById("ds-rounds-safe-probe");
  if (!probe) {
    probe = page.createElement("div");
    probe.id = "ds-rounds-safe-probe";
    probe.style.cssText =
      "position:fixed;top:0;left:0;width:0;height:0;visibility:hidden;pointer-events:none;" +
      "padding:var(--ds-safe-top,env(safe-area-inset-top,0px)) " +
      "var(--ds-safe-right,env(safe-area-inset-right,0px)) " +
      "var(--ds-safe-bottom,env(safe-area-inset-bottom,0px)) " +
      "var(--ds-safe-left,env(safe-area-inset-left,0px));";
    page.body.append(probe);
  }
  const win = page.defaultView;
  if (!win) return { top: 0, right: 0, bottom: 0, left: 0 };
  const cs = win.getComputedStyle(probe);
  return {
    top: Number.parseFloat(cs.paddingTop) || 0,
    right: Number.parseFloat(cs.paddingRight) || 0,
    bottom: Number.parseFloat(cs.paddingBottom) || 0,
    left: Number.parseFloat(cs.paddingLeft) || 0,
  };
}

/**
 * Buttons for playing named recorded rounds on standalone pages.
 * Stands under or beside the scene picture when there is room inside the safe area, and
 * otherwise in an open corner of it, covering no reel, game button, readout, or chrome.
 */
export function startPageRounds({
  page,
  buttons,
  model,
  stage,
  backgroundRef,
  protectedRefs,
  queueRound,
  clearQueuedRound,
  triggerSpin,
  infoDialog,
  closeInfoDialog,
  disabled = false,
  blocked = false,
  initiallyHidden = false,
}: PageRoundsOptions): PageRounds {
  injectRoundsStyle(page);

  const win = page.defaultView;
  const listening = new AbortController();
  const { signal } = listening;

  const bar = page.createElement("div");
  bar.id = "ds-rounds";
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "Recorded rounds");
  if (initiallyHidden) bar.classList.add("ds-rounds-entering");

  const btnElements: {
    readonly el: HTMLButtonElement;
    readonly round: string;
  }[] = [];

  let stopped = false;
  let isBlocked = blocked;
  let inFlight = false;
  let activeRound: string | undefined;
  let fadeTimer: ReturnType<typeof setTimeout> | undefined;
  let resizeRafId = 0;

  const clearFade = () => {
    if (fadeTimer !== undefined) {
      clearTimeout(fadeTimer);
      fadeTimer = undefined;
    }
    bar.classList.remove("ds-fs-faded");
  };

  const scheduleFade = () => {
    clearFade();
    if (stopped) return;
    if (page.fullscreenElement) {
      fadeTimer = setTimeout(() => {
        fadeTimer = undefined;
        if (!stopped && page.fullscreenElement)
          bar.classList.add("ds-fs-faded");
      }, 3000);
    }
  };

  const syncBusy = () => {
    const busy =
      disabled || isBlocked || inFlight || model.read("lifecycle") !== "idle";
    for (const item of btnElements) {
      item.el.disabled = busy;
      item.el.classList.toggle(
        "ds-round-active",
        !disabled && !isBlocked && busy && activeRound === item.round,
      );
    }
  };

  for (const entry of buttons) {
    const btn = page.createElement("button");
    btn.type = "button";
    btn.className = "ds-round-btn";
    btn.dataset["round"] = entry.round;
    btn.textContent = entry.label;
    // A press dragged off gets no click, and would leave the next Space to this button.
    btn.addEventListener("mousedown", (press) => press.preventDefault(), {
      signal,
    });
    btn.addEventListener(
      "click",
      (event) => {
        event.stopPropagation();
        if (
          disabled ||
          isBlocked ||
          inFlight ||
          model.read("lifecycle") !== "idle"
        ) {
          return;
        }
        inFlight = true;
        activeRound = entry.round;
        syncBusy();
        if (bar.classList.contains("ds-rounds-in-info")) {
          // Close the info window before the round begins so the round is visible immediately.
          closeInfoDialog?.(event);
        } else if (fromPointer(event)) {
          // The press left the focus where it was, maybe on another button.
          giveKeysBack(page);
        }
        queueRound(entry.round);
        triggerSpin();
        // If triggerSpin did not leave idle immediately (e.g. blocked or not yet started),
        // release the queued round so it never leaks into a later normal spin.
        queueMicrotask(() => {
          if (stopped) return;
          if (inFlight && model.read("lifecycle") === "idle") {
            clearQueuedRound();
            inFlight = false;
            activeRound = undefined;
            syncBusy();
          }
        });
      },
      { signal },
    );
    bar.append(btn);
    btnElements.push({ el: btn, round: entry.round });
  }

  page.body.append(bar);

  const unsubLifecycle = model.subscribe(["lifecycle"], () => {
    if (model.read("lifecycle") === "idle") {
      clearQueuedRound();
      inFlight = false;
      activeRound = undefined;
    }
    syncBusy();
  });
  syncBusy();

  const collectProtectedBoxes = (offsetX: number, offsetY: number): Box[] => {
    const boxes: Box[] = [];
    for (const ref of protectedRefs) {
      const corners = stage.corners(ref);
      const box = corners
        ? boxFromCorners(corners, offsetX, offsetY)
        : undefined;
      if (box) {
        boxes.push({
          left: box.left - 4,
          top: box.top - 4,
          right: box.right + 4,
          bottom: box.bottom + 4,
        });
      }
    }
    // The page's own corner elements, or those of the shared interface.
    for (const el of page.querySelectorAll<HTMLElement>(
      "#ds-fs, #ds-info-btn, .sb-credit, .sb-actions button, .sb-controls > *",
    )) {
      if (el.hidden || el.closest("#ds-info-pop")) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        boxes.push({
          left: r.left - 4,
          top: r.top - 4,
          right: r.right + 4,
          bottom: r.bottom + 4,
        });
      }
    }
    return boxes;
  };

  const measureBar = (
    column: boolean,
  ): { readonly w: number; readonly h: number } => {
    if (bar.parentElement !== page.body) {
      page.body.append(bar);
    }
    bar.classList.remove("ds-rounds-in-info");
    bar.classList.toggle("ds-rounds-col", column);
    const r = bar.getBoundingClientRect();
    return { w: Math.ceil(r.width), h: Math.ceil(r.height) };
  };

  const applyPlacement = (left: number, top: number, column: boolean) => {
    if (bar.parentElement !== page.body) {
      page.body.append(bar);
    }
    bar.classList.remove("ds-rounds-in-info");
    bar.classList.toggle("ds-rounds-col", column);
    bar.style.left = `${Math.round(left)}px`;
    bar.style.top = `${Math.round(top)}px`;
    bar.style.right = "auto";
    bar.style.bottom = "auto";
  };

  const mountInInfoDialog = () => {
    if (!infoDialog) return false;
    if (bar.parentElement !== infoDialog) {
      infoDialog.append(bar);
    }
    bar.classList.remove("ds-rounds-col");
    bar.classList.add("ds-rounds-in-info");
    bar.style.left = "";
    bar.style.top = "";
    bar.style.right = "";
    bar.style.bottom = "";
    return true;
  };

  const layout = () => {
    if (stopped) return;
    const previouslyFocused =
      page.activeElement instanceof HTMLElement &&
      bar.contains(page.activeElement)
        ? page.activeElement
        : undefined;
    const vw = Math.max(
      1,
      win?.innerWidth || page.documentElement.clientWidth || 1,
    );
    const vh = Math.max(
      1,
      win?.innerHeight || page.documentElement.clientHeight || 1,
    );
    const insets = readSafeInsets(page);
    const pad = 6;
    const safe: Box = {
      left: insets.left + pad,
      top: insets.top + pad,
      right: vw - insets.right - pad,
      bottom: vh - insets.bottom - pad,
    };

    const bgCorners = backgroundRef ? stage.corners(backgroundRef) : undefined;
    const canvasRect = page.querySelector("canvas")?.getBoundingClientRect();
    const offsetX = canvasRect?.left ?? 0;
    const offsetY = canvasRect?.top ?? 0;
    const picture: Box =
      (bgCorners ? boxFromCorners(bgCorners, offsetX, offsetY) : undefined) ??
      (canvasRect
        ? {
            left: canvasRect.left,
            top: canvasRect.top,
            right: canvasRect.right,
            bottom: canvasRect.bottom,
          }
        : safe);

    const protectedBoxes = collectProtectedBoxes(offsetX, offsetY);
    const rowSize = measureBar(false);
    const colSize = measureBar(true);

    interface Candidate {
      readonly left: number;
      readonly top: number;
      readonly w: number;
      readonly h: number;
      readonly column: boolean;
    }

    const fitsSafe = (c: Candidate): boolean =>
      c.left >= safe.left - 0.5 &&
      c.top >= safe.top - 0.5 &&
      c.left + c.w <= safe.right + 0.5 &&
      c.top + c.h <= safe.bottom + 0.5;

    const totalOverlap = (c: Candidate): number => {
      const box: Box = {
        left: c.left,
        top: c.top,
        right: c.left + c.w,
        bottom: c.top + c.h,
      };
      let sum = 0;
      for (const p of protectedBoxes) sum += overlapArea(box, p);
      return sum;
    };

    const candidates: Candidate[] = [];

    // 1. Under the picture when there is room inside the safe area.
    const belowSpace = safe.bottom - picture.bottom;
    if (belowSpace >= rowSize.h + 4) {
      candidates.push({
        left: safe.left + (safe.right - safe.left - rowSize.w) / 2,
        top: picture.bottom + (belowSpace - rowSize.h) / 2,
        w: rowSize.w,
        h: rowSize.h,
        column: false,
      });
    }

    // 2. Beside the picture (right or left letterbox) when there is room inside the safe area.
    const rightSpace = safe.right - picture.right;
    if (rightSpace >= colSize.w + 4) {
      candidates.push({
        left: picture.right + (rightSpace - colSize.w) / 2,
        top: safe.top + (safe.bottom - safe.top - colSize.h) / 2,
        w: colSize.w,
        h: colSize.h,
        column: true,
      });
    }
    const leftSpace = picture.left - safe.left;
    if (leftSpace >= colSize.w + 4) {
      candidates.push({
        left: safe.left + (leftSpace - colSize.w) / 2,
        top: safe.top + (safe.bottom - safe.top - colSize.h) / 2,
        w: colSize.w,
        h: colSize.h,
        column: true,
      });
    }

    // 3. Otherwise in an open corner of the picture, inside the safe area and clear of chrome.
    const creditEl = page.querySelector<HTMLElement>(".sb-credit");
    const creditBottom = creditEl
      ? Math.max(safe.top, creditEl.getBoundingClientRect().bottom + 6)
      : safe.top;
    const rightChrome = [
      page.querySelector<HTMLElement>("#ds-fs"),
      page.querySelector<HTMLElement>("#ds-info-btn"),
    ].filter((el): el is HTMLElement => el !== null);
    const rightChromeBottom = rightChrome.reduce(
      (max, el) => Math.max(max, el.getBoundingClientRect().bottom + 6),
      safe.top,
    );

    const cornerPairs: readonly {
      readonly w: number;
      readonly h: number;
      readonly column: boolean;
    }[] = [
      { ...rowSize, column: false },
      { ...colSize, column: true },
    ];
    for (const sz of cornerPairs) {
      // Bottom-left, top-left (below credit), bottom-right, top-right (below corner buttons),
      // top-center, and bottom-center.
      candidates.push(
        { left: safe.left, top: safe.bottom - sz.h, ...sz },
        { left: safe.left, top: creditBottom, ...sz },
        { left: safe.right - sz.w, top: safe.bottom - sz.h, ...sz },
        { left: safe.right - sz.w, top: rightChromeBottom, ...sz },
        {
          left: safe.left + (safe.right - safe.left - sz.w) / 2,
          top: safe.top,
          ...sz,
        },
        {
          left: safe.left + (safe.right - safe.left - sz.w) / 2,
          top: safe.bottom - sz.h,
          ...sz,
        },
      );
    }

    let best: Candidate | undefined;
    for (const c of candidates) {
      if (!fitsSafe(c)) continue;
      if (totalOverlap(c) === 0) {
        best = c;
        break;
      }
    }

    if (best) {
      applyPlacement(best.left, best.top, best.column);
    } else if (!mountInInfoDialog()) {
      // Only reached if no info dialog was provided; clamp inside safe area.
      const left = Math.max(safe.left, safe.right - rowSize.w);
      const top = Math.max(safe.top, safe.bottom - rowSize.h);
      applyPlacement(left, top, false);
    }
    if (previouslyFocused && page.activeElement !== previouslyFocused) {
      previouslyFocused.focus();
    }
  };

  let lastBgSig = "";
  let pendingDrawChecks = 3;
  const bgSignature = (): string => {
    const bg = backgroundRef ? stage.corners(backgroundRef) : undefined;
    return bg?.[0] && bg[2]
      ? `${Math.round(bg[0].x)},${Math.round(bg[0].y)},${Math.round(bg[2].x)},${Math.round(bg[2].y)}`
      : "";
  };

  layout();
  lastBgSig = bgSignature();

  const onResize = () => {
    if (stopped) return;
    // Recompute now and re-check across the next few stage draws once the new scene box settles.
    pendingDrawChecks = 3;
    layout();
    lastBgSig = bgSignature();
    if (win) {
      if (resizeRafId !== 0) win.cancelAnimationFrame(resizeRafId);
      resizeRafId = win.requestAnimationFrame(() => {
        resizeRafId = 0;
        if (stopped) return;
        layout();
        lastBgSig = bgSignature();
      });
    }
  };
  const wake = () => {
    if (page.fullscreenElement) scheduleFade();
  };
  const syncFS = () => {
    if (page.fullscreenElement) scheduleFade();
    else clearFade();
    onResize();
  };

  const styleObserver =
    typeof MutationObserver === "function"
      ? new MutationObserver(() => {
          if (stopped) return;
          layout();
          lastBgSig = bgSignature();
        })
      : undefined;
  styleObserver?.observe(page.documentElement, {
    attributes: true,
    attributeFilter: ["style"],
  });

  win?.addEventListener("resize", onResize, { signal });
  win?.addEventListener("orientationchange", onResize, { signal });
  page.addEventListener("fullscreenchange", syncFS, { signal });
  page.addEventListener("pointerdown", wake, { passive: true, signal });
  page.addEventListener("keydown", wake, { passive: true, signal });

  return {
    show() {
      if (stopped) return;
      bar.classList.remove("ds-rounds-entering");
      pendingDrawChecks = 3;
      layout();
      lastBgSig = bgSignature();
    },
    setBlocked(next: boolean) {
      if (stopped) return;
      isBlocked = next;
      syncBusy();
    },
    layout,
    onStageDraw() {
      if (stopped || pendingDrawChecks === 0) return;
      const next = bgSignature();
      if (next === "") return;
      pendingDrawChecks -= 1;
      if (next !== lastBgSig) {
        lastBgSig = next;
        pendingDrawChecks = 0;
        layout();
      }
    },
    stop() {
      if (stopped) return;
      stopped = true;
      clearFade();
      if (resizeRafId !== 0) {
        win?.cancelAnimationFrame(resizeRafId);
        resizeRafId = 0;
      }
      unsubLifecycle();
      styleObserver?.disconnect();
      listening.abort();
      bar.remove();
      page.getElementById("ds-rounds-safe-probe")?.remove();
    },
  };
}
