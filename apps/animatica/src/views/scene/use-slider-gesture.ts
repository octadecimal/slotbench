import type { DocumentCommand } from "@slotbench/animatica-document";
import {
  useEffect,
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
}

interface BlockedPointer {
  readonly instanceId: number;
  readonly controlId: string;
  readonly inputEl?: HTMLInputElement | undefined;
  readonly realValue?: string | undefined;
}

let nextInstanceId = 1;

const pageGesture: {
  active: ActivePageGesture | null;
  readonly blockedPointers: Map<number, BlockedPointer>;
  readonly cancelledPointers: Set<number>;
  readonly cancelledControls: Set<string>;
  readonly blockedKeys: Set<string>;
  readonly cancelledKeys: Set<string>;
  listenerCount: number;
} = {
  active: null,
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

function cancelActivePageGesture(keepPointerUntilUp: boolean): boolean {
  const g = pageGesture.active;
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
  return true;
}

function handleWindowPointerMove(e: PointerEvent) {
  const g = pageGesture.active;
  if (!g || g.mode !== "pointer" || g.pointerId !== e.pointerId) return;
  if (!g.onPointerMove) return;
  if (!g.studio.hasActiveGesture()) {
    cancelActivePageGesture(true);
    return;
  }
  const cmd = g.onPointerMove(e);
  if (cmd !== null) {
    g.studio.runGestureCommand(cmd, g.owner);
  }
}

function handleWindowPointerUp(e: PointerEvent) {
  const blocked = pageGesture.blockedPointers.get(e.pointerId);
  if (blocked) {
    pageGesture.blockedPointers.delete(e.pointerId);
    if (blocked.inputEl && blocked.realValue !== undefined) {
      blocked.inputEl.value = blocked.realValue;
    }
  }
  if (pageGesture.cancelledPointers.delete(e.pointerId)) {
    if (pageGesture.cancelledPointers.size === 0) {
      pageGesture.cancelledControls.clear();
    }
  }
  const g = pageGesture.active;
  if (!g || g.mode !== "pointer" || g.pointerId !== e.pointerId) return;
  pageGesture.active = null;
  pageGesture.cancelledControls.delete(controlKey(g.instanceId, g.controlId));
  if (!g.studio.hasActiveGesture()) return;
  g.studio.endGesture(g.owner);
}

function handleWindowPointerCancel(e: PointerEvent) {
  const blocked = pageGesture.blockedPointers.get(e.pointerId);
  if (blocked) {
    pageGesture.blockedPointers.delete(e.pointerId);
    if (blocked.inputEl && blocked.realValue !== undefined) {
      blocked.inputEl.value = blocked.realValue;
    }
  }
  pageGesture.cancelledPointers.delete(e.pointerId);
  const g = pageGesture.active;
  if (g && g.mode === "pointer" && g.pointerId === e.pointerId) {
    cancelActivePageGesture(false);
  } else if (pageGesture.cancelledPointers.size === 0) {
    pageGesture.cancelledControls.clear();
  }
}

function handleWindowLostPointerCapture(e: PointerEvent) {
  const g = pageGesture.active;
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

  const sliderHandlers = (sliderId: string, realValue?: string) => ({
    onPointerDown: (e: ReactPointerEvent<HTMLInputElement>) => {
      if (!studio || e.button !== 0) return;
      if (pageGesture.active !== null || studio.hasActiveGesture()) {
        e.preventDefault();
        pageGesture.blockedPointers.set(e.pointerId, {
          instanceId,
          controlId: sliderId,
          inputEl: e.currentTarget,
          realValue: realValue ?? e.currentTarget.value,
        });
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
          startInputValue: e.currentTarget.value,
          pointerId: e.pointerId,
        };
      }
    },
    onPointerUp: (e: ReactPointerEvent<HTMLInputElement>) => {
      const blocked = pageGesture.blockedPointers.get(e.pointerId);
      if (blocked) {
        pageGesture.blockedPointers.delete(e.pointerId);
        if (blocked.inputEl && blocked.realValue !== undefined) {
          blocked.inputEl.value = blocked.realValue;
        }
      }
      const g = pageGesture.active;
      if (
        studio &&
        g &&
        g.instanceId === instanceId &&
        g.controlId === sliderId &&
        g.mode === "pointer" &&
        g.pointerId === e.pointerId
      ) {
        pageGesture.active = null;
        pageGesture.cancelledControls.delete(controlKey(instanceId, sliderId));
        if (studio.hasActiveGesture()) {
          studio.endGesture(g.owner);
        }
      }
    },
    onLostPointerCapture: (e: ReactPointerEvent<HTMLInputElement>) => {
      const g = pageGesture.active;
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
      if (!studio || !GESTURE_SLIDER_KEYS.has(e.key)) return;
      const g = pageGesture.active;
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
      if (pageGesture.active !== null || studio.hasActiveGesture()) {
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
          startInputValue: e.currentTarget.value,
          key: e.key,
        };
      }
    },
    onKeyUp: (e: ReactKeyboardEvent<HTMLInputElement>) => {
      pageGesture.blockedKeys.delete(e.key);
      if (pageGesture.cancelledKeys.delete(e.key)) {
        pageGesture.cancelledControls.delete(controlKey(instanceId, sliderId));
        return;
      }
      const g = pageGesture.active;
      if (
        studio &&
        g &&
        g.instanceId === instanceId &&
        g.controlId === sliderId &&
        g.mode === "key" &&
        g.key === e.key
      ) {
        pageGesture.active = null;
        if (studio.hasActiveGesture()) {
          studio.endGesture(g.owner);
        }
      }
    },
    onBlur: () => {
      const g = pageGesture.active;
      if (
        studio &&
        g &&
        g.instanceId === instanceId &&
        g.controlId === sliderId &&
        g.mode === "key"
      ) {
        pageGesture.active = null;
        if (studio.hasActiveGesture()) {
          studio.endGesture(g.owner);
        }
      }
    },
  });

  const applySliderChange = (
    sliderId: string,
    runWithOwner: (gestureOwner: string | undefined) => void,
    inputEl?: HTMLInputElement | null,
    realValue?: string,
  ): boolean => {
    if (!studio) return false;
    const syncBack = () => {
      if (inputEl && realValue !== undefined) {
        inputEl.value = realValue;
      }
    };
    const active = pageGesture.active;
    if (active !== null) {
      if (active.instanceId !== instanceId || active.controlId !== sliderId) {
        syncBack();
        return false;
      }
      if (!studio.hasActiveGesture()) {
        cancelActivePageGesture(true);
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
      pageGesture.cancelledControls.has(controlKey(instanceId, sliderId)) ||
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
    const g = pageGesture.active;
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
    if (pageGesture.active !== null || studio.hasActiveGesture()) {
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
      const g = pageGesture.active;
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
        if (!studio.hasActiveGesture()) {
          cancelActivePageGesture(true);
          return;
        }
        const cmd = onKeyStep(e.key);
        if (cmd !== null) {
          studio.runGestureCommand(cmd, g.owner);
        }
        return;
      }
      if (pageGesture.active !== null || studio.hasActiveGesture()) {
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
      const g = pageGesture.active;
      if (
        studio &&
        g &&
        g.instanceId === instanceId &&
        g.controlId === controlId &&
        g.mode === "key" &&
        g.key === e.key
      ) {
        pageGesture.active = null;
        if (studio.hasActiveGesture()) {
          studio.endGesture(g.owner);
        }
      }
    },
    onBlur: () => {
      const g = pageGesture.active;
      if (
        studio &&
        g &&
        g.instanceId === instanceId &&
        g.controlId === controlId &&
        g.mode === "key"
      ) {
        pageGesture.active = null;
        if (studio.hasActiveGesture()) {
          studio.endGesture(g.owner);
        }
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
