import type { DocumentCommand } from "@slotbench/animatica-document";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

export const GESTURE_SLIDER_KEYS = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

export interface SliderGestureStudio {
  readonly beginGesture: (owner: string) => boolean;
  readonly hasActiveGesture: () => boolean;
  readonly activeGestureOwner: () => string | undefined;
  readonly runCommand: (command: DocumentCommand) => void;
  readonly runGestureCommand: (command: DocumentCommand, owner: string) => void;
  readonly endGesture: (owner: string) => void;
  readonly cancelGesture: (owner: string) => void;
}

interface ActivePageGesture {
  readonly instanceId: number;
  readonly studio: SliderGestureStudio;
  readonly owner: string;
  readonly controlId: string;
  readonly mode: "pointer" | "key";
  readonly startInputValue?: string | undefined;
  readonly pointerId?: number | undefined;
  readonly captureTarget?: Element | undefined;
  readonly key?: string | undefined;
  readonly onPointerMove?:
    ((e: PointerEvent) => DocumentCommand | null) | undefined;
  resumeViaPointerMove?: boolean | undefined;
}

interface BlockedPointer {
  readonly instanceId: number;
  readonly controlId: string;
}

interface ControlBinding {
  el: HTMLInputElement | null;
  value: string;
}

let nextInstanceId = 1;

const pageGesture: {
  active: ActivePageGesture | null;
  readonly controls: Map<string, ControlBinding>;
  readonly blockedPointers: Map<number, BlockedPointer>;
  readonly cancelledPointers: Set<number>;
  readonly cancelledControls: Set<string>;
  readonly blockedKeys: Set<string>;
  readonly cancelledKeys: Set<string>;
  listenerCount: number;
} = {
  active: null,
  controls: new Map(),
  blockedPointers: new Map(),
  cancelledPointers: new Set(),
  cancelledControls: new Set(),
  blockedKeys: new Set(),
  cancelledKeys: new Set(),
  listenerCount: 0,
};

function controlKey(instanceId: number, controlId: string): string {
  return `${instanceId.toString()}:${controlId}`;
}

function registerControlValue(
  instanceId: number,
  controlId: string,
  value: string | undefined,
  el?: HTMLInputElement | null,
) {
  const key = controlKey(instanceId, controlId);
  const existing = pageGesture.controls.get(key);
  if (existing) {
    if (value !== undefined) existing.value = value;
    if (el !== undefined && el !== null) existing.el = el;
  } else if (value !== undefined || el) {
    pageGesture.controls.set(key, {
      el: el ?? null,
      value: value ?? el?.value ?? "",
    });
  }
}

function syncControlInput(key: string) {
  const entry = pageGesture.controls.get(key);
  if (entry?.el && entry.el.isConnected && entry.el.value !== entry.value) {
    entry.el.value = entry.value;
  }
}

function syncAllControlInputs() {
  for (const key of pageGesture.controls.keys()) {
    syncControlInput(key);
  }
}

/**
 * The document is the single authority for whether a gesture is open.
 * An owner on the page counts only while the document still holds that exact
 * gesture; if it was closed externally (for example by Undo, Redo, or closing
 * the panel), drop the stale page lock before anything checks who holds the page.
 */
function livePageGesture(): ActivePageGesture | null {
  const g = pageGesture.active;
  if (!g) return null;
  if (g.studio.activeGestureOwner() !== g.owner) {
    pageGesture.active = null;
    pageGesture.blockedPointers.clear();
    pageGesture.blockedKeys.clear();
    pageGesture.cancelledPointers.clear();
    pageGesture.cancelledKeys.clear();
    pageGesture.cancelledControls.clear();
    syncAllControlInputs();
    return null;
  }
  return g;
}

function isControlBlockedByPointer(
  instanceId: number,
  controlId: string,
): boolean {
  for (const entry of pageGesture.blockedPointers.values()) {
    if (entry.instanceId === instanceId && entry.controlId === controlId) {
      return true;
    }
  }
  return false;
}

export function cancelActivePageGesture(keepPointerUntilUp: boolean): boolean {
  const g = livePageGesture();
  if (!g) return false;
  pageGesture.active = null;
  if (g.mode === "pointer" && g.pointerId !== undefined) {
    if (keepPointerUntilUp) {
      pageGesture.cancelledPointers.add(g.pointerId);
      pageGesture.cancelledControls.add(controlKey(g.instanceId, g.controlId));
    } else {
      pageGesture.cancelledPointers.delete(g.pointerId);
      if (pageGesture.cancelledPointers.size === 0) {
        pageGesture.cancelledControls.clear();
      }
    }
  } else if (g.mode === "key" && g.key !== undefined) {
    pageGesture.cancelledKeys.add(g.key);
    pageGesture.cancelledControls.add(controlKey(g.instanceId, g.controlId));
  }
  g.studio.cancelGesture(g.owner);
  syncAllControlInputs();
  return true;
}

const nativeInputValueSetter =
  typeof HTMLInputElement !== "undefined"
    ? Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
    : undefined;

function driveRangeInputFromClientX(el: HTMLInputElement, clientX: number) {
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0) return;
  const min = Number(el.min);
  const max = Number(el.max);
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return;
  const parsedStep = Number(el.step);
  const step = Number.isFinite(parsedStep) && parsedStep > 0 ? parsedStep : 1;
  const thumbHalf = 9;
  const usable = Math.max(1, rect.width - thumbHalf * 2);
  const frac = Math.max(
    0,
    Math.min(1, (clientX - (rect.left + thumbHalf)) / usable),
  );
  const raw = min + frac * (max - min);
  const stepped = Math.max(
    min,
    Math.min(max, min + Math.round((raw - min) / step) * step),
  );
  // Avoid floating-point drift like 0.30000000000000004 for decimal steps.
  const decimals = (el.step.split(".")[1] ?? "").length;
  const nextStr = decimals > 0 ? stepped.toFixed(decimals) : stepped.toString();
  if (el.value === nextStr) return;
  if (nativeInputValueSetter) {
    nativeInputValueSetter.call(el, nextStr);
  } else {
    el.value = nextStr;
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

function handleWindowPointerMove(e: PointerEvent) {
  const g = livePageGesture();
  if (!g || g.mode !== "pointer" || g.pointerId !== e.pointerId) return;
  if (g.onPointerMove) {
    const cmd = g.onPointerMove(e);
    if (cmd !== null) {
      g.studio.runGestureCommand(cmd, g.owner);
    }
    return;
  }
  // When a second contact landed and lifted on the same <input type="range">,
  // Chromium's native range drag stops firing `input` for the first finger even
  // though `pointermove` keeps arriving. Drive the range input from finger 1's X.
  if (
    g.resumeViaPointerMove &&
    !isControlBlockedByPointer(g.instanceId, g.controlId)
  ) {
    const entry = pageGesture.controls.get(
      controlKey(g.instanceId, g.controlId),
    );
    if (entry?.el && entry.el.isConnected) {
      driveRangeInputFromClientX(entry.el, e.clientX);
    }
  }
}

function handleWindowPointerUp(e: PointerEvent) {
  const blocked = pageGesture.blockedPointers.get(e.pointerId);
  if (blocked) {
    pageGesture.blockedPointers.delete(e.pointerId);
    const activeAfterUnblock = livePageGesture();
    if (
      activeAfterUnblock &&
      activeAfterUnblock.mode === "pointer" &&
      !activeAfterUnblock.onPointerMove &&
      activeAfterUnblock.instanceId === blocked.instanceId &&
      activeAfterUnblock.controlId === blocked.controlId
    ) {
      activeAfterUnblock.resumeViaPointerMove = true;
    }
    syncControlInput(controlKey(blocked.instanceId, blocked.controlId));
  }
  if (pageGesture.cancelledPointers.delete(e.pointerId)) {
    if (pageGesture.cancelledPointers.size === 0) {
      pageGesture.cancelledControls.clear();
    }
    syncAllControlInputs();
  }
  const g = livePageGesture();
  if (!g || g.mode !== "pointer" || g.pointerId !== e.pointerId) return;
  pageGesture.active = null;
  pageGesture.cancelledControls.delete(controlKey(g.instanceId, g.controlId));
  g.studio.endGesture(g.owner);
  syncControlInput(controlKey(g.instanceId, g.controlId));
}

function handleWindowPointerCancel(e: PointerEvent) {
  const blocked = pageGesture.blockedPointers.get(e.pointerId);
  if (blocked) {
    pageGesture.blockedPointers.delete(e.pointerId);
    const activeAfterUnblock = livePageGesture();
    if (
      activeAfterUnblock &&
      activeAfterUnblock.mode === "pointer" &&
      !activeAfterUnblock.onPointerMove &&
      activeAfterUnblock.instanceId === blocked.instanceId &&
      activeAfterUnblock.controlId === blocked.controlId
    ) {
      activeAfterUnblock.resumeViaPointerMove = true;
    }
    syncControlInput(controlKey(blocked.instanceId, blocked.controlId));
  }
  pageGesture.cancelledPointers.delete(e.pointerId);
  const g = livePageGesture();
  if (g && g.mode === "pointer" && g.pointerId === e.pointerId) {
    cancelActivePageGesture(false);
  } else if (pageGesture.cancelledPointers.size === 0) {
    pageGesture.cancelledControls.clear();
    syncAllControlInputs();
  }
}

function handleWindowLostPointerCapture(e: PointerEvent) {
  const g = livePageGesture();
  if (!g || g.mode !== "pointer" || g.pointerId !== e.pointerId) return;
  if (g.captureTarget !== undefined && e.target !== g.captureTarget) return;
  cancelActivePageGesture(true);
}

function handleWindowKeyDown(e: KeyboardEvent) {
  if (e.key !== "Escape") return;
  if (cancelActivePageGesture(true)) {
    e.preventDefault();
    e.stopPropagation();
  }
}

function handleWindowKeyUp(e: KeyboardEvent) {
  pageGesture.blockedKeys.delete(e.key);
  if (pageGesture.cancelledKeys.delete(e.key)) {
    if (
      pageGesture.cancelledKeys.size === 0 &&
      pageGesture.cancelledPointers.size === 0
    ) {
      pageGesture.cancelledControls.clear();
    }
    syncAllControlInputs();
    return;
  }
  const g = livePageGesture();
  if (g && g.mode === "key" && g.key === e.key) {
    pageGesture.active = null;
    g.studio.endGesture(g.owner);
    syncControlInput(controlKey(g.instanceId, g.controlId));
  }
}

function handleWindowBlur() {
  cancelActivePageGesture(true);
  pageGesture.blockedKeys.clear();
}

function attachPageListeners() {
  if (pageGesture.listenerCount === 0) {
    window.addEventListener("pointermove", handleWindowPointerMove);
    window.addEventListener("pointerup", handleWindowPointerUp, true);
    window.addEventListener("pointercancel", handleWindowPointerCancel, true);
    window.addEventListener(
      "lostpointercapture",
      handleWindowLostPointerCapture,
      true,
    );
    window.addEventListener("keydown", handleWindowKeyDown, true);
    window.addEventListener("keyup", handleWindowKeyUp, true);
    window.addEventListener("blur", handleWindowBlur);
  }
  pageGesture.listenerCount += 1;
}

function detachPageListeners(instanceId: number) {
  if (pageGesture.active?.instanceId === instanceId) {
    pageGesture.active = null;
  }
  const prefix = `${instanceId.toString()}:`;
  for (const key of [...pageGesture.controls.keys()]) {
    if (key.startsWith(prefix)) {
      pageGesture.controls.delete(key);
    }
  }
  for (const [ptrId, entry] of [...pageGesture.blockedPointers.entries()]) {
    if (entry.instanceId === instanceId) {
      pageGesture.blockedPointers.delete(ptrId);
    }
  }
  pageGesture.listenerCount = Math.max(0, pageGesture.listenerCount - 1);
  if (pageGesture.listenerCount === 0) {
    window.removeEventListener("pointermove", handleWindowPointerMove);
    window.removeEventListener("pointerup", handleWindowPointerUp, true);
    window.removeEventListener(
      "pointercancel",
      handleWindowPointerCancel,
      true,
    );
    window.removeEventListener(
      "lostpointercapture",
      handleWindowLostPointerCapture,
      true,
    );
    window.removeEventListener("keydown", handleWindowKeyDown, true);
    window.removeEventListener("keyup", handleWindowKeyUp, true);
    window.removeEventListener("blur", handleWindowBlur);
    pageGesture.active = null;
    pageGesture.controls.clear();
    pageGesture.blockedPointers.clear();
    pageGesture.cancelledPointers.clear();
    pageGesture.cancelledControls.clear();
    pageGesture.blockedKeys.clear();
    pageGesture.cancelledKeys.clear();
  }
}

export function useSliderGesture(
  scope: string,
  clipId: string,
  studio: SliderGestureStudio | null,
) {
  const instanceIdRef = useRef<number>(0);
  if (instanceIdRef.current === 0) {
    instanceIdRef.current = nextInstanceId;
    nextInstanceId += 1;
  }
  const instanceId = instanceIdRef.current;
  const hasStudio = studio !== null;

  useEffect(() => {
    if (!hasStudio) return;
    attachPageListeners();
    return () => {
      detachPageListeners(instanceId);
    };
  }, [hasStudio, instanceId]);

  // Write the real document value into every range input owned by this instance
  // after each render so native thumb position never lags behind React state
  // after a blocked contact, Escape, Undo, or touchCancel.
  useLayoutEffect(() => {
    const prefix = `${instanceId.toString()}:`;
    for (const key of pageGesture.controls.keys()) {
      if (key.startsWith(prefix)) {
        syncControlInput(key);
      }
    }
  });

  const sliderHandlers = (sliderId: string, realValue?: string) => {
    registerControlValue(instanceId, sliderId, realValue);
    return {
      onPointerDown: (e: ReactPointerEvent<HTMLInputElement>) => {
        registerControlValue(instanceId, sliderId, realValue, e.currentTarget);
        if (!studio || e.button !== 0) return;
        if (livePageGesture() !== null || studio.hasActiveGesture()) {
          e.preventDefault();
          pageGesture.blockedPointers.set(e.pointerId, {
            instanceId,
            controlId: sliderId,
          });
          syncControlInput(controlKey(instanceId, sliderId));
          return;
        }
        pageGesture.cancelledPointers.delete(e.pointerId);
        pageGesture.cancelledControls.delete(controlKey(instanceId, sliderId));
        const owner = `${scope}:${clipId}:ptr:${sliderId}:${e.pointerId.toString()}`;
        if (studio.beginGesture(owner)) {
          pageGesture.active = {
            instanceId,
            studio,
            owner,
            controlId: sliderId,
            mode: "pointer",
            startInputValue: realValue ?? e.currentTarget.value,
            pointerId: e.pointerId,
          };
        }
      },
      onPointerUp: (e: ReactPointerEvent<HTMLInputElement>) => {
        registerControlValue(instanceId, sliderId, realValue, e.currentTarget);
        const blocked = pageGesture.blockedPointers.get(e.pointerId);
        if (blocked) {
          pageGesture.blockedPointers.delete(e.pointerId);
          syncControlInput(controlKey(blocked.instanceId, blocked.controlId));
        }
        const g = livePageGesture();
        if (
          studio &&
          g &&
          g.instanceId === instanceId &&
          g.controlId === sliderId &&
          g.mode === "pointer" &&
          g.pointerId === e.pointerId
        ) {
          pageGesture.active = null;
          pageGesture.cancelledControls.delete(
            controlKey(instanceId, sliderId),
          );
          studio.endGesture(g.owner);
          syncControlInput(controlKey(instanceId, sliderId));
        }
      },
      onLostPointerCapture: (e: ReactPointerEvent<HTMLInputElement>) => {
        const g = livePageGesture();
        if (
          studio &&
          g &&
          g.instanceId === instanceId &&
          g.controlId === sliderId &&
          g.mode === "pointer" &&
          g.pointerId === e.pointerId
        ) {
          cancelActivePageGesture(true);
        }
      },
      onKeyDown: (e: ReactKeyboardEvent<HTMLInputElement>) => {
        registerControlValue(instanceId, sliderId, realValue, e.currentTarget);
        if (!studio || !GESTURE_SLIDER_KEYS.has(e.key)) return;
        const g = livePageGesture();
        const sameActiveKey =
          g !== null &&
          g.instanceId === instanceId &&
          g.controlId === sliderId &&
          g.mode === "key" &&
          g.key === e.key;
        if (e.repeat || sameActiveKey) {
          if (
            pageGesture.cancelledKeys.has(e.key) ||
            pageGesture.blockedKeys.has(e.key)
          ) {
            e.preventDefault();
            return;
          }
          if (!sameActiveKey) {
            e.preventDefault();
          }
          return;
        }
        if (g !== null || studio.hasActiveGesture()) {
          e.preventDefault();
          pageGesture.blockedKeys.add(e.key);
          return;
        }
        pageGesture.cancelledKeys.delete(e.key);
        pageGesture.cancelledControls.delete(controlKey(instanceId, sliderId));
        const owner = `${scope}:${clipId}:key:${sliderId}:${e.key}`;
        if (studio.beginGesture(owner)) {
          pageGesture.active = {
            instanceId,
            studio,
            owner,
            controlId: sliderId,
            mode: "key",
            startInputValue: realValue ?? e.currentTarget.value,
            key: e.key,
          };
        }
      },
      onKeyUp: (e: ReactKeyboardEvent<HTMLInputElement>) => {
        pageGesture.blockedKeys.delete(e.key);
        if (pageGesture.cancelledKeys.delete(e.key)) {
          pageGesture.cancelledControls.delete(
            controlKey(instanceId, sliderId),
          );
          syncControlInput(controlKey(instanceId, sliderId));
          return;
        }
        const g = livePageGesture();
        if (
          studio &&
          g &&
          g.instanceId === instanceId &&
          g.controlId === sliderId &&
          g.mode === "key" &&
          g.key === e.key
        ) {
          pageGesture.active = null;
          studio.endGesture(g.owner);
          syncControlInput(controlKey(instanceId, sliderId));
        }
      },
      onBlur: () => {
        const g = livePageGesture();
        if (
          studio &&
          g &&
          g.instanceId === instanceId &&
          g.controlId === sliderId &&
          g.mode === "key"
        ) {
          pageGesture.active = null;
          studio.endGesture(g.owner);
          syncControlInput(controlKey(instanceId, sliderId));
        }
      },
    };
  };

  const applySliderChange = (
    sliderId: string,
    runWithOwner: (gestureOwner: string | undefined) => void,
    inputEl?: HTMLInputElement | null,
    realValue?: string,
  ): boolean => {
    if (!studio) return false;
    registerControlValue(instanceId, sliderId, realValue, inputEl);
    const key = controlKey(instanceId, sliderId);
    const syncBack = () => {
      syncControlInput(key);
    };
    const active = livePageGesture();
    if (active !== null) {
      if (
        active.instanceId !== instanceId ||
        active.controlId !== sliderId ||
        isControlBlockedByPointer(instanceId, sliderId)
      ) {
        syncBack();
        return false;
      }
      runWithOwner(active.owner);
      return true;
    }
    if (studio.hasActiveGesture()) {
      syncBack();
      return false;
    }
    if (
      pageGesture.cancelledPointers.size > 0 ||
      pageGesture.cancelledControls.has(key) ||
      isControlBlockedByPointer(instanceId, sliderId)
    ) {
      syncBack();
      return false;
    }
    runWithOwner(undefined);
    return true;
  };

  const applySliderCommand = (
    sliderId: string,
    command: DocumentCommand,
    inputEl?: HTMLInputElement | null,
    realValue?: string,
  ) => {
    applySliderChange(
      sliderId,
      (owner) => {
        if (!studio) return;
        if (owner !== undefined) {
          studio.runGestureCommand(command, owner);
        } else {
          studio.runCommand(command);
        }
      },
      inputEl,
      realValue,
    );
  };

  const isAtGestureStart = (sliderId: string, inputValue: string): boolean => {
    const g = livePageGesture();
    return Boolean(
      g &&
      g.instanceId === instanceId &&
      g.controlId === sliderId &&
      g.startInputValue === inputValue,
    );
  };

  const beginPointerDrag = (
    controlId: string,
    e: ReactPointerEvent<HTMLElement>,
    captureTarget: HTMLElement | null,
    onPointerMove: (moveEvent: PointerEvent) => DocumentCommand | null,
  ): boolean => {
    if (!studio || e.button !== 0) return false;
    if (livePageGesture() !== null || studio.hasActiveGesture()) {
      e.preventDefault();
      pageGesture.blockedPointers.set(e.pointerId, {
        instanceId,
        controlId,
      });
      return false;
    }
    pageGesture.cancelledPointers.delete(e.pointerId);
    pageGesture.cancelledControls.delete(controlKey(instanceId, controlId));
    const owner = `${scope}:${clipId}:drag:${controlId}:${e.pointerId.toString()}`;
    if (!studio.beginGesture(owner)) return false;
    e.preventDefault();
    const targetEl: Element | undefined =
      e.target instanceof Element ? e.target : (captureTarget ?? undefined);
    if (targetEl) {
      try {
        targetEl.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic pointer events without an active browser pointer cannot be captured.
      }
    }
    pageGesture.active = {
      instanceId,
      studio,
      owner,
      controlId,
      mode: "pointer",
      pointerId: e.pointerId,
      captureTarget: targetEl,
      onPointerMove,
    };
    return true;
  };

  const keyControlHandlers = (
    controlId: string,
    onKeyStep: (key: string) => DocumentCommand | null,
  ) => ({
    onKeyDown: (e: ReactKeyboardEvent<HTMLElement>) => {
      if (!studio || !GESTURE_SLIDER_KEYS.has(e.key)) return;
      e.preventDefault();
      const g = livePageGesture();
      const sameActiveKey =
        g !== null &&
        g.instanceId === instanceId &&
        g.controlId === controlId &&
        g.mode === "key" &&
        g.key === e.key;
      if (e.repeat || sameActiveKey) {
        if (
          pageGesture.cancelledKeys.has(e.key) ||
          pageGesture.blockedKeys.has(e.key)
        ) {
          return;
        }
        if (!sameActiveKey) {
          return;
        }
        const cmd = onKeyStep(e.key);
        if (cmd !== null) {
          studio.runGestureCommand(cmd, g.owner);
        }
        return;
      }
      if (g !== null || studio.hasActiveGesture()) {
        pageGesture.blockedKeys.add(e.key);
        return;
      }
      pageGesture.cancelledKeys.delete(e.key);
      pageGesture.cancelledControls.delete(controlKey(instanceId, controlId));
      const owner = `${scope}:${clipId}:key:${controlId}:${e.key}`;
      if (!studio.beginGesture(owner)) return;
      pageGesture.active = {
        instanceId,
        studio,
        owner,
        controlId,
        mode: "key",
        key: e.key,
      };
      const cmd = onKeyStep(e.key);
      if (cmd !== null) {
        studio.runGestureCommand(cmd, owner);
      }
    },
    onKeyUp: (e: ReactKeyboardEvent<HTMLElement>) => {
      pageGesture.blockedKeys.delete(e.key);
      if (pageGesture.cancelledKeys.delete(e.key)) {
        pageGesture.cancelledControls.delete(controlKey(instanceId, controlId));
        return;
      }
      const g = livePageGesture();
      if (
        studio &&
        g &&
        g.instanceId === instanceId &&
        g.controlId === controlId &&
        g.mode === "key" &&
        g.key === e.key
      ) {
        pageGesture.active = null;
        studio.endGesture(g.owner);
      }
    },
    onBlur: () => {
      const g = livePageGesture();
      if (
        studio &&
        g &&
        g.instanceId === instanceId &&
        g.controlId === controlId &&
        g.mode === "key"
      ) {
        pageGesture.active = null;
        studio.endGesture(g.owner);
      }
    },
  });

  return {
    sliderHandlers,
    applySliderChange,
    applySliderCommand,
    isAtGestureStart,
    beginPointerDrag,
    keyControlHandlers,
  };
}
