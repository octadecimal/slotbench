import type { PageInfo } from "mechanaria-engine-core/document";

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
  "#ds-info-btn.ds-slot-1{right:calc(var(--ds-right) + 46px)}",
  "#ds-info-pop{position:fixed;top:calc(var(--ds-top) + 44px);right:var(--ds-right);z-index:30;width:min(340px,calc(100vw - var(--ds-left) - var(--ds-right) - 4px));max-height:calc(100dvh - var(--ds-top) - 52px - var(--ds-safe-bottom));box-sizing:border-box;padding:18px 20px;border-radius:16px;background:rgba(27,27,34,0.96);color:#fff4e6;border:1px solid rgb(255 244 230 / 0.13);box-shadow:0 12px 36px rgba(0,0,0,0.55);font-family:system-ui,-apple-system,sans-serif;font-size:14.5px;line-height:1.45;opacity:0;transform:translateY(6px);pointer-events:none;transition:opacity 180ms ease,transform 180ms ease;overflow:hidden auto;overscroll-behavior:contain;scrollbar-width:thin}",
  "#ds-info-pop.ds-open{opacity:1;transform:translateY(0);pointer-events:auto}",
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
  ".sb-credit{position:fixed;z-index:20;top:calc(var(--ds-top) + 13px);left:var(--ds-left);display:inline-flex;align-items:flex-start;gap:4px;min-height:36px;padding:4px 6px;color:#fff4e6;opacity:0.6;font:500 7.5px/9px system-ui,sans-serif;letter-spacing:.01em;white-space:nowrap;text-decoration:none;text-shadow:0 1px 2px rgb(0 0 0/.75),0 0 8px rgb(0 0 0/.45);border-radius:8px;transition:opacity 0.35s ease;-webkit-tap-highlight-color:transparent}",
  ".sb-credit svg{width:7px;height:9px;flex:none;filter:drop-shadow(0 1px 2px rgb(0 0 0/.55))}",
  ".sb-credit:hover,.sb-credit:focus-visible{opacity:1}",
  ".sb-credit:focus-visible{outline:2px solid #a594ff;outline-offset:3px}",
].join("");

export interface PageChromeOptions {
  readonly page: Document;
  readonly fullscreen: boolean;
  readonly credit: boolean;
  readonly info?: PageInfo;
  /** Fixed plain-text note appended to the info window when standalone recorded-round buttons are active. */
  readonly chosenRoundNote?: string;
  readonly initiallyHidden?: boolean;
}

export interface PageChrome {
  readonly show: () => void;
  readonly infoDialog: HTMLDivElement | undefined;
  readonly closeInfo: (restoreFocus: boolean, immediate?: boolean) => void;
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

/**
 * Corner elements over the game canvas (full screen button, info button with dialog,
 * and Slotbench credit link). Uses plain dark grounds with no backdrop-filter.
 */
export function startPageChrome({
  page,
  fullscreen,
  credit,
  info,
  chosenRoundNote,
  initiallyHidden = false,
}: PageChromeOptions): PageChrome {
  injectChromeStyle(page);

  const listening = new AbortController();
  const { signal } = listening;
  const created: HTMLElement[] = [];
  const cornerElements: HTMLElement[] = [];
  const fadeButtons: HTMLElement[] = [];

  let fsBtn: HTMLButtonElement | undefined;
  let infoBtn: HTMLButtonElement | undefined;
  let pop: HTMLDivElement | undefined;
  let popOpen = false;
  let fadeTimer: ReturnType<typeof setTimeout> | undefined;
  let hideTimer: ReturnType<typeof setTimeout> | undefined;

  const clearFade = () => {
    if (fadeTimer !== undefined) {
      clearTimeout(fadeTimer);
      fadeTimer = undefined;
    }
    for (const btn of fadeButtons) btn.classList.remove("ds-fs-faded");
  };

  const scheduleFade = () => {
    clearFade();
    if (page.fullscreenElement && !popOpen) {
      fadeTimer = setTimeout(() => {
        fadeTimer = undefined;
        if (page.fullscreenElement && !popOpen) {
          for (const btn of fadeButtons) btn.classList.add("ds-fs-faded");
        }
      }, 3000);
    }
  };

  let slot = 0;

  if (fullscreen && supportsFullscreen(page)) {
    fsBtn = page.createElement("button");
    fsBtn.id = "ds-fs";
    fsBtn.className = `ds-corner-btn${initiallyHidden ? " ds-corner-entering" : ""}`;
    fsBtn.type = "button";
    fsBtn.setAttribute("aria-label", "Enter full screen");
    fsBtn.setAttribute("aria-pressed", "false");
    fsBtn.innerHTML = ICON_ENTER;
    page.body.append(fsBtn);
    created.push(fsBtn);
    cornerElements.push(fsBtn);
    fadeButtons.push(fsBtn);
    slot += 1;

    fsBtn.addEventListener(
      "click",
      (event) => {
        event.stopPropagation();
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
      if (!fsBtn) return;
      const active = Boolean(page.fullscreenElement);
      fsBtn.innerHTML = active ? ICON_EXIT : ICON_ENTER;
      fsBtn.setAttribute(
        "aria-label",
        active ? "Exit full screen" : "Enter full screen",
      );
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

  const closeInfo = (restoreFocus: boolean, immediate = false) => {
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
        if (!popOpen && pop) pop.setAttribute("hidden", "");
      }, 190);
    }
    if (restoreFocus) infoBtn?.focus();
    scheduleFade();
  };

  if (info) {
    infoBtn = page.createElement("button");
    infoBtn.id = "ds-info-btn";
    infoBtn.className = `ds-corner-btn${slot > 0 ? ` ds-slot-${slot}` : ""}${initiallyHidden ? " ds-corner-entering" : ""}`;
    infoBtn.type = "button";
    infoBtn.setAttribute("aria-label", "About this demo");
    infoBtn.setAttribute("aria-expanded", "false");
    infoBtn.setAttribute("aria-controls", "ds-info-pop");
    infoBtn.innerHTML = ICON_INFO;
    page.body.append(infoBtn);
    created.push(infoBtn);
    cornerElements.push(infoBtn);
    fadeButtons.push(infoBtn);

    pop = page.createElement("div");
    pop.id = "ds-info-pop";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-modal", "false");
    pop.setAttribute("aria-labelledby", "ds-info-title");
    pop.setAttribute("hidden", "");

    const head = page.createElement("div");
    head.className = "ds-info-head";
    const titleEl = page.createElement("h2");
    titleEl.id = "ds-info-title";
    titleEl.className = "ds-info-title";
    titleEl.textContent = info.title;
    const closeBtn = page.createElement("button");
    closeBtn.className = "ds-info-close";
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "Close");
    closeBtn.innerHTML = ICON_CLOSE;
    head.append(titleEl, closeBtn);
    pop.append(head);

    if (info.summary) {
      const sumEl = page.createElement("p");
      sumEl.className = "ds-info-sum";
      sumEl.textContent = info.summary;
      pop.append(sumEl);
    }

    if (info.points && info.points.length > 0) {
      const list = page.createElement("ul");
      list.className = "ds-info-pts";
      for (const point of info.points) {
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

    page.body.append(pop);
    created.push(pop);

    const openPop = () => {
      if (popOpen || !pop || !infoBtn) return;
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
        if (popOpen) closeInfo(false);
        else openPop();
      },
      { signal },
    );

    closeBtn.addEventListener(
      "click",
      (event) => {
        event.stopPropagation();
        closeInfo(true);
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
        closeInfo(false);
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
    const link = page.createElement("a");
    link.className = `sb-credit${initiallyHidden ? " ds-corner-entering" : ""}`;
    link.href = SLOTBENCH_HREF;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.innerHTML = `<svg viewBox="96 54 320 404" aria-hidden="true"><g transform="translate(250 194)">${REEL_PATH}</g><g transform="translate(262 318) rotate(180)">${REEL_PATH}</g></svg><span>Built with Slotbench \u00B7 ${CREDIT_AUTHOR}</span>`;
    page.body.append(link);
    created.push(link);
    cornerElements.push(link);
  }

  return {
    show() {
      for (const el of cornerElements) {
        el.classList.remove("ds-corner-entering");
      }
    },
    infoDialog: pop,
    closeInfo,
    stop() {
      clearFade();
      if (hideTimer !== undefined) {
        clearTimeout(hideTimer);
        hideTimer = undefined;
      }
      listening.abort();
      for (const el of created) el.remove();
    },
  };
}
