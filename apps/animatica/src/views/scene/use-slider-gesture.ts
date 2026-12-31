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

interface ResumeAnchor {
  readonly value: number;
  readonly clientX: number;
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
  readonly onGestureEnd?: ((committed: boolean) => void) | undefined;
  lastClientX?: number | undefined;
  resumeAnchor?: ResumeAnchor | undefined;
  driveFromPointerPosition?: boolean | undefined;
  allowNextInput?: boolean | undefined;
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
  /** pointerId -> controlKey for a held pointer whose gesture already ended. */
  readonly cancelledPointers: Map<number, string>;
  /** key -> controlKey for a held key whose gesture already ended. */
  readonly cancelledKeys: Map<string, string>;
  readonly blockedKeys: Set<string>;
  listenerCount: number;
} = {
  active: null,
  controls: new Map(),
  blockedPointers: new Map(),
  cancelledPointers: new Map(),
  cancelledKeys: new Map(),
  blockedKeys: new Set(),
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

/**
 * One page element can serve several controls in turn, such as the Starts slider
 * of one block after another. Only the control it shows now may write to it.
 */
function bindControlInput(key: string, el: HTMLInputElement) {
  for (const [otherKey, entry] of pageGesture.controls) {
    if (entry.el === el && otherKey !== key) entry.el = null;
  }
  const entry = pageGesture.controls.get(key);
  if (entry) entry.el = el;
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

function hasCancelledPointer(key: string): boolean {
  for (const cancelledKey of pageGesture.cancelledPointers.values()) {
    if (cancelledKey === key) return true;
  }
  return false;
}

function isControlCancelled(key: string): boolean {
  if (hasCancelledPointer(key)) return true;
  for (const cancelledKey of pageGesture.cancelledKeys.values()) {
    if (cancelledKey === key) return true;
  }
  return false;
}

/**
 * Single retirement path when a gesture ends before its press releases
 * (Escape, Undo, Redo, layout switch, lost capture, blur, or pointercancel).
 * The gesture ends immediately, while the held press stays marked dead until
 * its pointerup/pointercancel/keyup so residual input never fires standalone.
 */
function retireActivePageGesture(
  g: ActivePageGesture,
  keepPressDeadUntilUp: boolean,
) {
  pageGesture.active = null;
  const key = controlKey(g.instanceId, g.controlId);
  if (g.mode === "pointer" && g.pointerId !== undefined) {
    if (keepPressDeadUntilUp) {
      pageGesture.cancelledPointers.set(g.pointerId, key);
    } else {
      pageGesture.cancelledPointers.delete(g.pointerId);
    }
  } else if (g.mode === "key" && g.key !== undefined) {
    if (keepPressDeadUntilUp) {
      pageGesture.cancelledKeys.set(g.key, key);
    } else {
      pageGesture.cancelledKeys.delete(g.key);
    }
  }
  syncAllControlInputs();
  g.onGestureEnd?.(false);
}

/**
 * The document is the single authority for whether a gesture is open.
 * An owner on the page counts only while the document still holds that exact
 * gesture; if it was closed externally (Undo, Redo, layout switch, Back),
 * retire the gesture through the same path as Escape so the still-held press
 * stays dead until released.
 */
function livePageGesture(): ActivePageGesture | null {
  const g = pageGesture.active;
  if (!g) return null;
  if (g.studio.activeGestureOwner() !== g.owner) {
    retireActivePageGesture(g, true);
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
  retireActivePageGesture(g, keepPointerUntilUp);
  g.studio.cancelGesture(g.owner);
  syncAllControlInputs();
  return true;
}

function setNativeRangeValue(el: HTMLInputElement, nextStr: string) {
  Reflect.set(HTMLInputElement.prototype, "value", nextStr, el);
}

/**
 * Continue driving a range input from the exact value and horizontal position
 * finger 1 held when a blocking second contact lifted: no horizontal movement
 * means zero change, and moving back to anchor.clientX restores anchor.value.
 */
function driveRangeInputFromDelta(
  el: HTMLInputElement,
  anchor: ResumeAnchor,
  clientX: number,
  gesture: ActivePageGesture,
) {
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0) return;
  const min = Number(el.min);
  const max = Number(el.max);
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return;
  const parsedStep = Number(el.step);
  const step = Number.isFinite(parsedStep) && parsedStep > 0 ? parsedStep : 1;
  const thumbHalf = 9;
  const usable = Math.max(1, rect.width - thumbHalf * 2);
  const dx = clientX - anchor.clientX;
  const deltaValue = (dx / usable) * (max - min);
  const steppedDelta = Math.round(deltaValue / step) * step;
  const nextVal = Math.max(min, Math.min(max, anchor.value + steppedDelta));
  const decimals = (el.step.split(".")[1] ?? "").length;
  const nextStr = decimals > 0 ? nextVal.toFixed(decimals) : nextVal.toString();
  if (el.value === nextStr) return;
  setNativeRangeValue(el, nextStr);
  gesture.allowNextInput = true;
  try {
    el.dispatchEvent(new Event("input", { bubbles: true }));
  } finally {
    gesture.allowNextInput = false;
  }
  const entry = pageGesture.controls.get(
    controlKey(gesture.instanceId, gesture.controlId),
  );
  if (entry) entry.value = nextStr;
}

function driveRangeInputAtPosition(
  el: HTMLInputElement,
  clientX: number,
  gesture: ActivePageGesture,
) {
  const rect = el.getBoundingClientRect();
  const min = Number(el.min);
  if (rect.width <= 0 || !Number.isFinite(min)) return;
  driveRangeInputFromDelta(
    el,
    { value: min, clientX: rect.left + 9 },
    clientX,
    gesture,
  );
}

function captureResumeAnchorIfUnblocked(instanceId: number, controlId: string) {
  const g = livePageGesture();
  if (
    !g ||
    g.mode !== "pointer" ||
    g.onPointerMove ||
    g.instanceId !== instanceId ||
    g.controlId !== controlId ||
    isControlBlockedByPointer(instanceId, controlId)
  ) {
    return;
  }
  const key = controlKey(instanceId, controlId);
  const entry = pageGesture.controls.get(key);
  const value = Number(entry?.value ?? entry?.el?.value);
  if (Number.isFinite(value) && g.lastClientX !== undefined) {
    g.resumeAnchor = { value, clientX: g.lastClientX };
  }
}

function handleWindowPointerMove(e: PointerEvent) {
  // If a mouse button was released outside the window so pointerup was missed,
  // drop any stale cancelled mark for that mouse pointer once buttons === 0.
  if (e.pointerType === "mouse" && e.buttons === 0) {
    pageGesture.cancelledPointers.delete(e.pointerId);
  }
  const g = livePageGesture();
  if (
    g &&
    pageGesture.cancelledPointers.get(e.pointerId) ===
      controlKey(g.instanceId, g.controlId)
  ) {
    g.allowNextInput = false;
  }
  if (!g || g.mode !== "pointer" || g.pointerId !== e.pointerId) return;
  g.lastClientX = e.clientX;
  if (g.onPointerMove) {
    const cmd = g.onPointerMove(e);
    if (cmd !== null) {
      g.studio.runGestureCommand(cmd, g.owner);
    }
    return;
  }
  if (!isControlBlockedByPointer(g.instanceId, g.controlId)) {
    const entry = pageGesture.controls.get(
      controlKey(g.instanceId, g.controlId),
    );
    if (entry?.el && entry.el.isConnected) {
      if (g.driveFromPointerPosition) {
        driveRangeInputAtPosition(entry.el, e.clientX, g);
      } else if (g.resumeAnchor !== undefined) {
        driveRangeInputFromDelta(entry.el, g.resumeAnchor, e.clientX, g);
      }
    }
  }
}

function handleWindowPointerUp(e: PointerEvent) {
  const blocked = pageGesture.blockedPointers.get(e.pointerId);
  if (blocked) {
    pageGesture.blockedPointers.delete(e.pointerId);
    captureResumeAnchorIfUnblocked(blocked.instanceId, blocked.controlId);
    syncControlInput(controlKey(blocked.instanceId, blocked.controlId));
  }
  // Check livePageGesture BEFORE clearing cancelledPointers so a press whose
  // gesture was ended externally (Undo/Redo/layout) is retired and then
  // immediately unmarked on this release.
  const g = livePageGesture();
  if (pageGesture.cancelledPointers.delete(e.pointerId)) {
    syncAllControlInputs();
  }
  if (!g || g.mode !== "pointer" || g.pointerId !== e.pointerId) return;
  pageGesture.active = null;
  pageGesture.cancelledPointers.delete(e.pointerId);
  g.studio.endGesture(g.owner);
  g.onGestureEnd?.(true);
  syncControlInput(controlKey(g.instanceId, g.controlId));
}

function handleWindowPointerCancel(e: PointerEvent) {
  const blocked = pageGesture.blockedPointers.get(e.pointerId);
  if (blocked) {
    pageGesture.blockedPointers.delete(e.pointerId);
    captureResumeAnchorIfUnblocked(blocked.instanceId, blocked.controlId);
    syncControlInput(controlKey(blocked.instanceId, blocked.controlId));
  }
  const g = livePageGesture();
  if (pageGesture.cancelledPointers.delete(e.pointerId)) {
    syncAllControlInputs();
  }
  if (g && g.mode === "pointer" && g.pointerId === e.pointerId) {
    cancelActivePageGesture(false);
  }
}

function handleWindowLostPointerCapture(e: PointerEvent) {
  const g = livePageGesture();
  if (
    g &&
    pageGesture.cancelledPointers.get(e.pointerId) ===
      controlKey(g.instanceId, g.controlId)
  ) {
    g.allowNextInput = false;
  }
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
  // Check livePageGesture first so an externally-ended key press (e.g. Undo
  // removed Repeat from while Right was held) is retired and cleanly released.
  const g = livePageGesture();
  if (pageGesture.cancelledKeys.delete(e.key)) {
    syncAllControlInputs();
    return;
  }
  if (g && g.mode === "key" && g.key === e.key) {
    pageGesture.active = null;
    g.studio.endGesture(g.owner);
    g.onGestureEnd?.(true);
    syncControlInput(controlKey(g.instanceId, g.controlId));
  }
}

function handleWindowBlur() {
  cancelActivePageGesture(true);
  pageGesture.blockedKeys.clear();
}

function clearKeyMarksOnFreshPress({ key, repeat }: ReactKeyboardEvent) {
  if (!repeat) {
    pageGesture.cancelledKeys.delete(key);
    pageGesture.blockedKeys.delete(key);
  }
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
  for (const [ptrId, key] of [...pageGesture.cancelledPointers.entries()]) {
    if (key.startsWith(prefix)) {
      pageGesture.cancelledPointers.delete(ptrId);
    }
  }
  for (const [k, key] of [...pageGesture.cancelledKeys.entries()]) {
    if (key.startsWith(prefix)) {
      pageGesture.cancelledKeys.delete(k);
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
    pageGesture.cancelledKeys.clear();
    pageGesture.blockedKeys.clear();
  }
}

export interface SliderGestureOptions {
  readonly onGestureEnd?: (controlId: string, committed: boolean) => void;
}

export function useSliderGesture(
  scope: string,
  clipId: string,
  studio: SliderGestureStudio | null,
  options?: SliderGestureOptions,
) {
  const onGestureEndRef = useRef(options?.onGestureEnd);
  onGestureEndRef.current = options?.onGestureEnd;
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
  // after a blocked contact, Escape, Undo, Redo, layout switch, or touchCancel.
  useLayoutEffect(() => {
    const prefix = `${instanceId.toString()}:`;
    for (const key of pageGesture.controls.keys()) {
      if (key.startsWith(prefix)) {
        syncControlInput(key);
      }
    }
  });

  const sliderHandlers = (sliderId: string, realValue: string) => {
    registerControlValue(instanceId, sliderId, realValue);
    return {
      // A new function on every render, so React calls it again on every commit.
      ref: (el: HTMLInputElement | null) => {
        if (el) bindControlInput(controlKey(instanceId, sliderId), el);
      },
      onPointerDown: (e: ReactPointerEvent<HTMLInputElement>) => {
        registerControlValue(instanceId, sliderId, realValue, e.currentTarget);
        if (!studio || e.button !== 0) return;
        // A fresh pointerdown on this pointerId starts a new press, clearing
        // any leftover cancelled mark from a prior release outside the window.
        pageGesture.cancelledPointers.delete(e.pointerId);
        if (livePageGesture() !== null || studio.hasActiveGesture()) {
          e.preventDefault();
          pageGesture.blockedPointers.set(e.pointerId, {
            instanceId,
            controlId: sliderId,
          });
          syncControlInput(controlKey(instanceId, sliderId));
          return;
        }
        const owner = `${scope}:${clipId}:ptr:${sliderId}:${e.pointerId.toString()}`;
        if (studio.beginGesture(owner)) {
          const hasCancelled = hasCancelledPointer(
            controlKey(instanceId, sliderId),
          );
          const nextActive: ActivePageGesture = {
            instanceId,
            studio,
            owner,
            controlId: sliderId,
            mode: "pointer",
            startInputValue: realValue,
            pointerId: e.pointerId,
            lastClientX: e.clientX,
            driveFromPointerPosition: hasCancelled,
            onGestureEnd: (committed) => {
              onGestureEndRef.current?.(sliderId, committed);
            },
          };
          pageGesture.active = nextActive;
          if (hasCancelled) {
            e.preventDefault();
            e.currentTarget.focus({ preventScroll: true });
            driveRangeInputAtPosition(e.currentTarget, e.clientX, nextActive);
          }
        }
      },
      onPointerUp: (e: ReactPointerEvent<HTMLInputElement>) => {
        registerControlValue(instanceId, sliderId, realValue, e.currentTarget);
        const blocked = pageGesture.blockedPointers.get(e.pointerId);
        if (blocked) {
          pageGesture.blockedPointers.delete(e.pointerId);
          captureResumeAnchorIfUnblocked(blocked.instanceId, blocked.controlId);
          syncControlInput(controlKey(blocked.instanceId, blocked.controlId));
        }
        const g = livePageGesture();
        pageGesture.cancelledPointers.delete(e.pointerId);
        if (
          studio &&
          g &&
          g.instanceId === instanceId &&
          g.controlId === sliderId &&
          g.mode === "pointer" &&
          g.pointerId === e.pointerId
        ) {
          pageGesture.active = null;
          studio.endGesture(g.owner);
          g.onGestureEnd?.(true);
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
        clearKeyMarksOnFreshPress(e);
        const g = livePageGesture();
        const sameActiveKey =
          g !== null &&
          g.instanceId === instanceId &&
          g.controlId === sliderId &&
          g.mode === "key" &&
          g.key === e.key;
        if (
          pageGesture.cancelledKeys.has(e.key) ||
          pageGesture.blockedKeys.has(e.key)
        ) {
          e.preventDefault();
          return;
        }
        if (e.repeat || sameActiveKey) {
          if (sameActiveKey) {
            g.allowNextInput = true;
          } else {
            e.preventDefault();
          }
          return;
        }
        if (g !== null || studio.hasActiveGesture()) {
          e.preventDefault();
          pageGesture.blockedKeys.add(e.key);
          return;
        }
        const owner = `${scope}:${clipId}:key:${sliderId}:${e.key}`;
        if (studio.beginGesture(owner)) {
          pageGesture.active = {
            instanceId,
            studio,
            owner,
            controlId: sliderId,
            mode: "key",
            startInputValue: realValue,
            key: e.key,
            allowNextInput: true,
            onGestureEnd: (committed) => {
              onGestureEndRef.current?.(sliderId, committed);
            },
          };
        }
      },
      onKeyUp: (e: ReactKeyboardEvent<HTMLInputElement>) => {
        pageGesture.blockedKeys.delete(e.key);
        const g = livePageGesture();
        if (pageGesture.cancelledKeys.delete(e.key)) {
          syncControlInput(controlKey(instanceId, sliderId));
          return;
        }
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
          g.onGestureEnd?.(true);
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
          g.onGestureEnd?.(true);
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
        isControlBlockedByPointer(instanceId, sliderId) ||
        ((hasCancelledPointer(key) || active.driveFromPointerPosition) &&
          !active.allowNextInput)
      ) {
        syncBack();
        return false;
      }
      if (active.mode === "key") active.allowNextInput = false;
      runWithOwner(active.owner);
      return true;
    }
    if (studio.hasActiveGesture()) {
      syncBack();
      return false;
    }
    if (
      isControlCancelled(key) ||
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
    pageGesture.cancelledPointers.delete(e.pointerId);
    if (livePageGesture() !== null || studio.hasActiveGesture()) {
      e.preventDefault();
      pageGesture.blockedPointers.set(e.pointerId, {
        instanceId,
        controlId,
      });
      return false;
    }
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
      lastClientX: e.clientX,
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
      clearKeyMarksOnFreshPress(e);
      const g = livePageGesture();
      const sameActiveKey =
        g !== null &&
        g.instanceId === instanceId &&
        g.controlId === controlId &&
        g.mode === "key" &&
        g.key === e.key;
      if (
        pageGesture.cancelledKeys.has(e.key) ||
        pageGesture.blockedKeys.has(e.key)
      ) {
        return;
      }
      if (e.repeat || sameActiveKey) {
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
      const g = livePageGesture();
      if (pageGesture.cancelledKeys.delete(e.key)) {
        return;
      }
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
