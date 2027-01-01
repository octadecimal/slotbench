import type { PageInfo } from "mechanaria-engine-core/document";
import type { PageStage } from "mechanaria-engine-frontend/systems/stage";
import type { ElementRef } from "./page-rounds.ts";

const SLOTBENCH_HREF = "https://slotbench.com/";
const CREDIT_AUTHOR = "\u00A9 2026 Dylan Heyes";

const REEL_PATH =
  '<path d="M-16 -106.8A108 108 0 0 0 -16 106.8Z" fill="#fff4e6" stroke="#fff4e6" stroke-width="32" stroke-linejoin="round"/>';

const ICON_ENTER =
  '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>';
const ICON_EXIT =
  '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3"/></svg>';
const ICON_INFO =
  '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>';
const ICON_CLOSE =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg>';

export const CHROME_CSS = [
  ":root{--ds-safe-top:env(safe-area-inset-top,0px);--ds-safe-right:env(safe-area-inset-right,0px);--ds-safe-bottom:env(safe-area-inset-bottom,0px);--ds-safe-left:env(safe-area-inset-left,0px);--ds-top:calc(max(var(--ds-safe-top),14px) + 8px);--ds-left:calc(var(--ds-safe-left) + 6px);--ds-right:calc(var(--ds-safe-right) + 6px)}",
  "@media (orientation:portrait){:root:fullscreen{--ds-top:calc(max(var(--ds-safe-top),28px) + 8px)}}",
  "@media (orientation:portrait) and (display-mode:fullscreen),(orientation:portrait) and (display-mode:standalone){:root{--ds-top:calc(max(var(--ds-safe-top),28px) + 8px)}}",
  "@media (orientation:landscape){:root{--ds-top:calc(max(var(--ds-safe-top),6px) + 4px)}}",
  ".ds-corner-btn{position:fixed;top:var(--ds-top);right:var(--ds-right);z-index:20;width:44px;height:44px;min-width:44px;min-height:44px;padding:0;border:0;background:transparent;color:#f3f6fb;display:flex;align-items:center;justify-content:center;cursor:pointer;opacity:0.86;transition:opacity 0.35s ease;touch-action:manipulation;box-shadow:none}",
  '.ds-corner-btn::before{content:"";position:absolute;inset:3px;border-radius:10px;border:1px solid rgba(255,255,255,0.2);background:rgba(11,15,20,0.66);box-shadow:0 2px 10px rgba(0,0,0,0.35);z-index:-1}',
  ".ds-corner-btn:focus-visible{outline:2px solid #ffd76a;outline-offset:1px;opacity:1}",
  ".ds-corner-btn.ds-fs-faded{opacity:0.14}",
  ".ds-corner-entering{opacity:0!important;pointer-events:none!important}",
  ".ds-fs-text{display:none}",
  ".ds-corner-btn.ds-in-info{position:static;inset:auto;width:100%;height:38px;min-height:38px;margin:10px 0 0;padding:0 12px;border-radius:10px;border:1px solid rgba(255,244,230,0.2);background:rgba(255,244,230,0.09);color:#fff4e6;font:600 13px/1 system-ui,-apple-system,sans-serif;gap:8px;opacity:1!important;justify-content:flex-start}",
  ".ds-corner-btn.ds-in-info::before{display:none}",
  ".ds-corner-btn.ds-in-info .ds-fs-text{display:inline}",
  "#ds-info-btn.ds-slot-1{right:calc(var(--ds-right) + 46px)}",
  "#ds-info-pop{position:fixed;top:calc(var(--ds-top) + 44px);right:var(--ds-right);z-index:30;width:min(340px,calc(100vw - var(--ds-left) - var(--ds-right) - 4px));max-height:calc(100dvh - var(--ds-top) - 52px - var(--ds-safe-bottom));box-sizing:border-box;padding:18px 20px;border-radius:16px;background:rgba(27,27,34,0.96);color:#fff4e6;border:1px solid rgb(255 244 230 / 0.13);box-shadow:0 12px 36px rgba(0,0,0,0.55);font-family:system-ui,-apple-system,sans-serif;font-size:14.5px;line-height:1.45;opacity:0;transform:translateY(6px);pointer-events:none;transition:opacity 180ms ease,transform 180ms ease;overflow:hidden auto;overscroll-behavior:contain;scrollbar-width:thin}",
  "#ds-info-pop.ds-open{opacity:1;transform:translateY(0);pointer-events:auto}",
  "#ds-info-pop:focus:not(:focus-visible){outline:none}",
  "#ds-info-pop:focus-visible{outline:2px solid #ffd76a;outline-offset:1px}",
  "@media (prefers-reduced-motion:reduce){#ds-info-pop,.ds-corner-btn,.sb-credit{transition:none;transform:none}}",
  ".ds-info-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;margin:0 0 8px}",
  ".ds-info-title{margin:0;font-size:17px;font-weight:600;line-height:1.3;color:#fff4e6}",
  ".ds-info-close{flex:none;width:28px;height:28px;margin:-4px -6px 0 0;padding:0;border:0;border-radius:8px;background:transparent;color:rgba(255,244,230,0.72);display:flex;align-items:center;justify-content:center;cursor:pointer;box-shadow:none}",
  ".ds-info-close:hover{background:rgba(255,244,230,0.1);color:#fff4e6}",
  ".ds-info-close:focus-visible{outline:2px solid #ffd76a;outline-offset:1px}",
  ".ds-info-sum{margin:0 0 10px;color:#fff4e6}",
  ".ds-info-pts{margin:0;padding-left:18px;color:rgba(255,244,230,0.78)}",
  ".ds-info-pts li{margin:0 0 5px}",
  ".ds-info-pts li:last-child{margin-bottom:0}",
  ".ds-info-note{margin:10px 0 0;padding-top:10px;border-top:1px solid rgb(255 244 230 / 0.13);font-size:12.5px;color:rgba(255,244,230,0.72)}",
  ".sb-credit{position:fixed;z-index:20;top:calc(var(--ds-top) + 13px);left:var(--ds-left);display:inline-flex;align-items:flex-start;gap:4px;min-height:36px;padding:4px 6px;color:#fff4e6;opacity:0.6;font:500 7.5px/9px system-ui,sans-serif;letter-spacing:.01em;white-space:nowrap;text-decoration:none;text-shadow:0 1px 2px rgb(0 0 0/.75),0 0 8px rgb(0 0 0/.45);border-radius:8px;transition:opacity 0.2s;-webkit-tap-highlight-color:transparent}",
  ".sb-credit.ds-in-info{position:static;inset:auto;display:inline-flex;align-items:center;min-height:28px;margin:10px 0 0;padding:4px 0;opacity:0.85!important;text-shadow:none}",
  ".sb-credit svg{width:7px;height:9px;flex:none;filter:drop-shadow(0 1px 2px rgb(0 0 0/.55))}",
  ".sb-credit:hover,.sb-credit:focus-visible{opacity:1}",
  ".sb-credit:focus-visible{outline:2px solid #a594ff;outline-offset:3px}",
  ".ds-corner-btn[hidden],#ds-info-pop[hidden],.sb-credit[hidden]{display:none!important}",
].join("");

interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/**
 * A screen reader's click can have a count and no pointer. Where a click does not say
 * what pointer made it, the count tells.
 */
const fromPointer = (click: MouseEvent) =>
  "pointerType" in click ? click.pointerType !== "" : click.detail > 0;

/**
 * A pressed button takes the focus, and one dragged off gets no click to give it back.
 * Keys still reach it.
 */
function keepFocusOnPress(button: HTMLElement, signal: AbortSignal) {
  button.addEventListener("mousedown", (press) => press.preventDefault(), {
    signal,
  });
}

export interface PageChromeOptions {
  readonly page: Document;
  readonly fullscreen: boolean;
  readonly credit: boolean;
  readonly info?: PageInfo;
  /** Fallback title used if an info window must be created to stow crowded corner controls. */
  readonly fallbackTitle?: string;
  /** Fixed plain-text note appended to the info window when standalone recorded-round buttons are active. */
  readonly chosenRoundNote?: string;
  readonly initiallyHidden?: boolean;
  readonly stage?: PageStage;
  readonly backgroundRef?: ElementRef;
  readonly protectedRefs?: readonly ElementRef[];
  readonly onLayout?: () => void;
}

export interface PageChrome {
  readonly show: () => void;
  readonly infoDialog: HTMLDivElement | undefined;
  /** `by` is the click or press that closes it, where there is one. */
  readonly closeInfo: (
    restoreFocus: boolean,
    immediate?: boolean,
    by?: MouseEvent,
  ) => void;
  readonly layout: () => void;
  readonly onStageDraw: () => void;
  readonly stop: () => void;
}

function injectChromeStyle(page: Document) {
  if (page.getElementById("ds-chrome-style")) return;
  const style = page.createElement("style");
  style.id = "ds-chrome-style";
  style.textContent = CHROME_CSS;
  page.head.append(style);
}

function supportsFullscreen(page: Document): boolean {
  return (
    typeof page.documentElement.requestFullscreen === "function" &&
    Boolean(page.fullscreenEnabled)
  );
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
  let probe = page.getElementById("ds-chrome-safe-probe");
  if (!probe) {
    probe = page.createElement("div");
    probe.id = "ds-chrome-safe-probe";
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
 * Corner elements over the game canvas (full screen button, info button with dialog,
 * and Slotbench credit link). Uses plain dark grounds with no backdrop-filter, and
 * relocates or stows crowded controls into the info window so nothing overlaps game UI.
 */
export function startPageChrome({
  page,
  fullscreen,
  credit,
  info,
  fallbackTitle,
  chosenRoundNote,
  initiallyHidden = false,
  stage,
  backgroundRef,
  protectedRefs,
  onLayout,
}: PageChromeOptions): PageChrome {
  injectChromeStyle(page);

  const win = page.defaultView;
  const listening = new AbortController();
  const { signal } = listening;
  const created: HTMLElement[] = [];
  const cornerElements: HTMLElement[] = [];
  const fadeButtons: HTMLElement[] = [];

  let stopped = false;
  let fsBtn: HTMLButtonElement | undefined;
  let infoBtn: HTMLButtonElement | undefined;
  let pop: HTMLDivElement | undefined;
  let creditLink: HTMLAnchorElement | undefined;
  let popOpen = false;
  let openedByPointer = false;
  let fadeTimer: ReturnType<typeof setTimeout> | undefined;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;
  let resizeRafId = 0;
  let infoForcedOnlyForStowed = false;

  const clearFade = () => {
    if (fadeTimer !== undefined) {
      clearTimeout(fadeTimer);
      fadeTimer = undefined;
    }
    for (const btn of fadeButtons) btn.classList.remove("ds-fs-faded");
  };

  const scheduleFade = () => {
    clearFade();
    if (stopped) return;
    if (page.fullscreenElement && !popOpen) {
      fadeTimer = setTimeout(() => {
        fadeTimer = undefined;
        if (!stopped && page.fullscreenElement && !popOpen) {
          for (const btn of fadeButtons) btn.classList.add("ds-fs-faded");
        }
      }, 3000);
    }
  };

  const hasFullscreen = fullscreen && supportsFullscreen(page);
  let slot = 0;

  if (hasFullscreen) {
    fsBtn = page.createElement("button");
    fsBtn.id = "ds-fs";
    fsBtn.className = `ds-corner-btn${initiallyHidden ? " ds-corner-entering" : ""}`;
    fsBtn.type = "button";
    fsBtn.setAttribute("aria-label", "Enter full screen");
    fsBtn.setAttribute("aria-pressed", "false");
    fsBtn.innerHTML = `${ICON_ENTER}<span class="ds-fs-text">Enter full screen</span>`;
    page.body.append(fsBtn);
    created.push(fsBtn);
    cornerElements.push(fsBtn);
    fadeButtons.push(fsBtn);
    slot += 1;
    keepFocusOnPress(fsBtn, signal);

    fsBtn.addEventListener(
      "click",
      (event) => {
        event.stopPropagation();
        // A button that has the focus would take the next Space, and not the game. A key
        // or a screen reader stays on its button. Behind the open info window nothing
        // may spin.
        if (fromPointer(event) && fsBtn) {
          const focused = page.activeElement;
          if (pop?.contains(fsBtn)) pop.focus();
          else if (focused instanceof HTMLElement) focused.blur();
        }
        if (page.fullscreenElement) {
          void page.exitFullscreen().catch((failure: unknown) => {
            console.warn("Could not exit full screen:", failure);
          });
        } else {
          void page.documentElement
            .requestFullscreen({ navigationUI: "hide" })
            .catch((failure: unknown) => {
              console.warn("Could not enter full screen:", failure);
            });
        }
      },
      { signal },
    );

    const syncFS = () => {
      if (!fsBtn || stopped) return;
      const active = Boolean(page.fullscreenElement);
      const label = active ? "Exit full screen" : "Enter full screen";
      fsBtn.innerHTML = `${active ? ICON_EXIT : ICON_ENTER}<span class="ds-fs-text">${label}</span>`;
      fsBtn.setAttribute("aria-label", label);
      fsBtn.setAttribute("aria-pressed", active ? "true" : "false");
      if (active) scheduleFade();
      else clearFade();
    };

    const wake = () => {
      if (page.fullscreenElement) scheduleFade();
    };

    page.addEventListener("fullscreenchange", syncFS, { signal });
    page.addEventListener("pointerdown", wake, { passive: true, signal });
    page.addEventListener("keydown", wake, { passive: true, signal });
    syncFS();
  }

  const closeInfo = (
    restoreFocus: boolean,
    immediate = false,
    by?: MouseEvent,
  ) => {
    if (!popOpen || !pop) return;
    popOpen = false;
    pop.classList.remove("ds-open");
    infoBtn?.setAttribute("aria-expanded", "false");
    if (hideTimer !== undefined) {
      clearTimeout(hideTimer);
      hideTimer = undefined;
    }
    if (immediate) {
      pop.setAttribute("hidden", "");
    } else {
      hideTimer = setTimeout(() => {
        hideTimer = undefined;
        if (!stopped && !popOpen && pop) pop.setAttribute("hidden", "");
      }, 190);
    }
    if (openedByPointer || (by && fromPointer(by))) {
      // Space goes to the game again.
      const focused = page.activeElement;
      if (
        focused instanceof HTMLElement &&
        (focused === infoBtn || focused === fsBtn || pop.contains(focused))
      ) {
        focused.blur();
      }
    } else if (restoreFocus) {
      infoBtn?.focus();
    }
    scheduleFade();
  };

  const effectiveInfo: PageInfo | undefined =
    info ??
    (hasFullscreen || credit
      ? { title: fallbackTitle || page.title || "About" }
      : undefined);
  infoForcedOnlyForStowed = info === undefined && effectiveInfo !== undefined;

  if (effectiveInfo) {
    infoBtn = page.createElement("button");
    infoBtn.id = "ds-info-btn";
    infoBtn.className = `ds-corner-btn${slot > 0 ? ` ds-slot-${slot}` : ""}${initiallyHidden ? " ds-corner-entering" : ""}`;
    infoBtn.type = "button";
    infoBtn.setAttribute("aria-label", "About this demo");
    infoBtn.setAttribute("aria-expanded", "false");
    infoBtn.setAttribute("aria-controls", "ds-info-pop");
    infoBtn.innerHTML = ICON_INFO;
    if (infoForcedOnlyForStowed) {
      infoBtn.hidden = true;
    } else {
      page.body.append(infoBtn);
    }
    created.push(infoBtn);
    cornerElements.push(infoBtn);
    fadeButtons.push(infoBtn);
    keepFocusOnPress(infoBtn, signal);

    pop = page.createElement("div");
    pop.id = "ds-info-pop";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-modal", "false");
    pop.setAttribute("aria-labelledby", "ds-info-title");
    // So that a click on its text leaves the focus in it, and Space does not spin behind it.
    pop.tabIndex = -1;
    pop.setAttribute("hidden", "");

    const head = page.createElement("div");
    head.className = "ds-info-head";
    const titleEl = page.createElement("h2");
    titleEl.id = "ds-info-title";
    titleEl.className = "ds-info-title";
    titleEl.textContent = effectiveInfo.title;
    const closeBtn = page.createElement("button");
    closeBtn.className = "ds-info-close";
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "Close");
    closeBtn.innerHTML = ICON_CLOSE;
    head.append(titleEl, closeBtn);
    pop.append(head);

    if (effectiveInfo.summary) {
      const sumEl = page.createElement("p");
      sumEl.className = "ds-info-sum";
      sumEl.textContent = effectiveInfo.summary;
      pop.append(sumEl);
    }

    if (effectiveInfo.points && effectiveInfo.points.length > 0) {
      const list = page.createElement("ul");
      list.className = "ds-info-pts";
      for (const point of effectiveInfo.points) {
        const item = page.createElement("li");
        item.textContent = point;
        list.append(item);
      }
      pop.append(list);
    }

    if (chosenRoundNote) {
      const noteEl = page.createElement("p");
      noteEl.className = "ds-info-note";
      noteEl.textContent = chosenRoundNote;
      pop.append(noteEl);
    }

    if (!infoForcedOnlyForStowed) {
      page.body.append(pop);
    }
    created.push(pop);

    const openPop = (byPointer: boolean) => {
      if (popOpen || !pop || !infoBtn) return;
      openedByPointer = byPointer;
      if (hideTimer !== undefined) {
        clearTimeout(hideTimer);
        hideTimer = undefined;
      }
      popOpen = true;
      clearFade();
      pop.removeAttribute("hidden");
      void pop.offsetHeight;
      pop.classList.add("ds-open");
      infoBtn.setAttribute("aria-expanded", "true");
      closeBtn.focus();
    };

    infoBtn.addEventListener(
      "click",
      (event) => {
        event.stopPropagation();
        if (popOpen) closeInfo(true, false, event);
        else openPop(fromPointer(event));
      },
      { signal },
    );

    closeBtn.addEventListener(
      "click",
      (event) => {
        event.stopPropagation();
        closeInfo(true, false, event);
      },
      { signal },
    );

    page.addEventListener(
      "pointerdown",
      (event) => {
        if (!popOpen || !pop || !infoBtn) return;
        const target = event.target;
        if (
          target instanceof Node &&
          (pop.contains(target) || infoBtn.contains(target))
        ) {
          return;
        }
        closeInfo(false, false, event);
      },
      { signal },
    );

    page.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Escape" && popOpen) {
          event.preventDefault();
          event.stopPropagation();
          closeInfo(true);
        }
      },
      { capture: true, signal },
    );
  }

  if (credit) {
    creditLink = page.createElement("a");
    creditLink.className = `sb-credit${initiallyHidden ? " ds-corner-entering" : ""}`;
    creditLink.href = SLOTBENCH_HREF;
    creditLink.target = "_blank";
    creditLink.rel = "noopener noreferrer";
    creditLink.innerHTML = `<svg viewBox="96 54 320 404" aria-hidden="true"><g transform="translate(250 194)">${REEL_PATH}</g><g transform="translate(262 318) rotate(180)">${REEL_PATH}</g></svg><span>Built with Slotbench \u00B7 ${CREDIT_AUTHOR}</span>`;
    page.body.append(creditLink);
    created.push(creditLink);
    cornerElements.push(creditLink);
  }

  let cachedCreditSize: { readonly w: number; readonly h: number } = {
    w: 170,
    h: 36,
  };

  const resetInlinePos = (el: HTMLElement) => {
    el.style.left = "";
    el.style.top = "";
    el.style.right = "";
    el.style.bottom = "";
  };

  const placeAt = (el: HTMLElement, box: Box, isDefault: boolean) => {
    if (el.parentElement !== page.body) {
      page.body.append(el);
    }
    el.classList.remove("ds-in-info");
    if (isDefault) {
      resetInlinePos(el);
    } else {
      el.style.left = `${Math.round(box.left)}px`;
      el.style.top = `${Math.round(box.top)}px`;
      el.style.right = "auto";
      el.style.bottom = "auto";
    }
  };

  const stowInInfo = (el: HTMLElement) => {
    if (!pop) return;
    const roundsEl = pop.querySelector("#ds-rounds");
    if (el.parentElement !== pop) {
      if (roundsEl) pop.insertBefore(el, roundsEl);
      else pop.append(el);
    }
    el.classList.add("ds-in-info");
    resetInlinePos(el);
  };

  const layout = () => {
    if (stopped) return;
    if (!stage || !protectedRefs || protectedRefs.length === 0) {
      onLayout?.();
      return;
    }

    const previouslyFocused =
      page.activeElement instanceof HTMLElement &&
      (page.activeElement === fsBtn ||
        page.activeElement === infoBtn ||
        page.activeElement === creditLink)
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
    const safe: Box = {
      left: insets.left + 6,
      top: insets.top + 6,
      right: vw - insets.right - 6,
      bottom: vh - insets.bottom - 6,
    };
    const isPortrait = vh > vw;
    const dsTop = isPortrait
      ? Math.max(insets.top, page.fullscreenElement ? 28 : 14) + 8
      : Math.max(insets.top, 6) + 4;

    const canvasRect = page.querySelector("canvas")?.getBoundingClientRect();
    const offsetX = canvasRect?.left ?? 0;
    const offsetY = canvasRect?.top ?? 0;
    const protectedBoxes: Box[] = [];
    for (const ref of protectedRefs) {
      const corners = stage.corners(ref);
      const box = corners
        ? boxFromCorners(corners, offsetX, offsetY)
        : undefined;
      if (box) {
        protectedBoxes.push({
          left: box.left - 2,
          top: box.top - 2,
          right: box.right + 2,
          bottom: box.bottom + 2,
        });
      }
    }

    const fitsClear = (box: Box, occupied: readonly Box[]): boolean => {
      if (
        box.left < insets.left - 0.5 ||
        box.top < insets.top - 0.5 ||
        box.right > vw - insets.right + 0.5 ||
        box.bottom > vh - insets.bottom + 0.5
      ) {
        return false;
      }
      for (const p of protectedBoxes) {
        if (overlapArea(box, p) > 0) return false;
      }
      for (const o of occupied) {
        if (overlapArea(box, o) > 0) return false;
      }
      return true;
    };

    const makeBox = (left: number, top: number, w: number, h: number): Box => ({
      left,
      top,
      right: left + w,
      bottom: top + h,
    });

    const findSpot = (
      w: number,
      h: number,
      preferred: readonly { readonly box: Box; readonly isDefault: boolean }[],
      occupied: readonly Box[],
    ): { readonly box: Box; readonly isDefault: boolean } | undefined => {
      for (const item of preferred) {
        if (fitsClear(item.box, occupied)) return item;
      }
      const candidates: Box[] = [
        makeBox(safe.right - w, dsTop, w, h),
        makeBox(safe.right - w, safe.top, w, h),
        makeBox(safe.right - w - 46, dsTop, w, h),
        makeBox(safe.right - w - 46, safe.top, w, h),
        makeBox(safe.left, dsTop, w, h),
        makeBox(safe.left, safe.top, w, h),
        makeBox(safe.right - w, safe.bottom - h, w, h),
        makeBox(safe.left, safe.bottom - h, w, h),
        makeBox(safe.right - w - 46, safe.bottom - h, w, h),
        makeBox(safe.left + 46, safe.bottom - h, w, h),
      ];
      for (const box of candidates) {
        if (fitsClear(box, occupied)) return { box, isDefault: false };
      }
      // Edge sweep inside the safe area for tight viewports/notches.
      const maxX = Math.floor(safe.right - w);
      const maxY = Math.floor(safe.bottom - h);
      const minX = Math.ceil(safe.left);
      const minY = Math.ceil(safe.top);
      for (const y of [minY, maxY]) {
        if (y < minY || y > maxY) continue;
        for (let x = maxX; x >= minX; x -= 12) {
          const box = makeBox(x, y, w, h);
          if (fitsClear(box, occupied)) return { box, isDefault: false };
        }
      }
      for (const x of [maxX, minX]) {
        if (x < minX || x > maxX) continue;
        for (let y = minY; y <= maxY; y += 12) {
          const box = makeBox(x, y, w, h);
          if (fitsClear(box, occupied)) return { box, isDefault: false };
        }
      }
      return undefined;
    };

    const btnW = 44;
    const btnH = 44;
    const fsDefault = makeBox(safe.right - btnW, dsTop, btnW, btnH);
    const infoDefault = fsBtn
      ? makeBox(safe.right - btnW - 46, dsTop, btnW, btnH)
      : fsDefault;

    if (creditLink && !creditLink.classList.contains("ds-in-info")) {
      const r = creditLink.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        cachedCreditSize = { w: Math.ceil(r.width), h: Math.ceil(r.height) };
      }
    }
    const creditDefault = makeBox(
      safe.left,
      dsTop + 13,
      cachedCreditSize.w,
      cachedCreditSize.h,
    );

    const placed: Box[] = [];
    let stowedAny = false;

    // 1. Place info button first if info was requested (never stows into itself).
    if (infoBtn && !infoForcedOnlyForStowed) {
      const preferred =
        fsBtn && fitsClear(fsDefault, [])
          ? [
              { box: infoDefault, isDefault: true },
              { box: fsDefault, isDefault: false },
            ]
          : [
              { box: fsDefault, isDefault: !fsBtn },
              { box: infoDefault, isDefault: Boolean(fsBtn) },
            ];
      const spot = findSpot(btnW, btnH, preferred, placed);
      if (spot) {
        infoBtn.hidden = false;
        placeAt(infoBtn, spot.box, spot.isDefault);
        placed.push(spot.box);
      } else {
        infoBtn.hidden = false;
        placeAt(infoBtn, infoDefault, true);
        placed.push(infoDefault);
      }
    }

    // 2. Place fullscreen button (or stow inside info window if no free place exists).
    if (fsBtn) {
      const spot = findSpot(
        btnW,
        btnH,
        [{ box: fsDefault, isDefault: true }],
        placed,
      );
      if (spot) {
        placeAt(fsBtn, spot.box, spot.isDefault);
        placed.push(spot.box);
      } else if (pop) {
        stowInInfo(fsBtn);
        stowedAny = true;
      } else {
        placeAt(fsBtn, fsDefault, true);
        placed.push(fsDefault);
      }
    }

    // 3. Place credit link (or stow inside info window if no free place exists).
    if (creditLink) {
      const spot = findSpot(
        cachedCreditSize.w,
        cachedCreditSize.h,
        [{ box: creditDefault, isDefault: true }],
        placed,
      );
      if (spot) {
        placeAt(creditLink, spot.box, spot.isDefault);
        placed.push(spot.box);
      } else if (pop) {
        stowInInfo(creditLink);
        stowedAny = true;
      } else {
        placeAt(creditLink, creditDefault, true);
        placed.push(creditDefault);
      }
    }

    // If info button was created only as a container for stowed controls, attach it only while needed.
    if (infoBtn && infoForcedOnlyForStowed) {
      if (stowedAny) {
        const spot = findSpot(
          btnW,
          btnH,
          [
            { box: infoDefault, isDefault: false },
            { box: fsDefault, isDefault: false },
          ],
          placed,
        );
        if (!infoBtn.isConnected) page.body.append(infoBtn);
        if (pop && !pop.isConnected) page.body.append(pop);
        infoBtn.hidden = false;
        placeAt(infoBtn, spot?.box ?? fsDefault, false);
        placed.push(spot?.box ?? fsDefault);
      } else {
        if (popOpen) closeInfo(false, true);
        infoBtn.hidden = true;
        infoBtn.remove();
        pop?.remove();
      }
    }

    if (previouslyFocused && page.activeElement !== previouslyFocused) {
      previouslyFocused.focus();
    }
    onLayout?.();
  };

  let lastBgSig = "";
  let pendingDrawChecks = 3;
  const bgSignature = (): string => {
    const bg =
      stage && backgroundRef ? stage.corners(backgroundRef) : undefined;
    return bg?.[0] && bg[2]
      ? `${Math.round(bg[0].x)},${Math.round(bg[0].y)},${Math.round(bg[2].x)},${Math.round(bg[2].y)}`
      : "";
  };

  layout();
  lastBgSig = bgSignature();

  const onResize = () => {
    if (stopped) return;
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

  const styleObserver =
    stage && protectedRefs && typeof MutationObserver === "function"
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

  if (stage && protectedRefs) {
    win?.addEventListener("resize", onResize, { signal });
    win?.addEventListener("orientationchange", onResize, { signal });
    page.addEventListener("fullscreenchange", onResize, { signal });
  }

  return {
    show() {
      if (stopped) return;
      for (const el of cornerElements) {
        el.classList.remove("ds-corner-entering");
      }
      pendingDrawChecks = 3;
      layout();
      lastBgSig = bgSignature();
    },
    infoDialog: pop,
    closeInfo,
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
      if (hideTimer !== undefined) {
        clearTimeout(hideTimer);
        hideTimer = undefined;
      }
      if (resizeRafId !== 0) {
        win?.cancelAnimationFrame(resizeRafId);
        resizeRafId = 0;
      }
      styleObserver?.disconnect();
      listening.abort();
      for (const el of created) el.remove();
      page.getElementById("ds-chrome-safe-probe")?.remove();
    },
  };
}
