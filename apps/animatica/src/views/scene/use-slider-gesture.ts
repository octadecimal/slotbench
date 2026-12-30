import type { DocumentCommand } from "@slotbench/animatica-document";
import {
  useEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

const SLIDER_KEYS = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

interface ActiveSliderGesture {
  readonly owner: string;
  readonly sliderId: string;
  readonly mode: "pointer" | "key";
  readonly startInputValue: string;
  readonly pointerId?: number;
  readonly key?: string;
}

export interface SliderGestureStudio {
  readonly beginGesture: (owner: string) => boolean;
  readonly hasActiveGesture: () => boolean;
  readonly runCommand: (command: DocumentCommand) => void;
  readonly runGestureCommand: (command: DocumentCommand, owner: string) => void;
  readonly endGesture: (owner: string) => void;
  readonly cancelGesture: (owner: string) => void;
}

export function useSliderGesture(
  scope: string,
  clipId: string,
  studio: SliderGestureStudio | null,
) {
  const gestureRef = useRef<ActiveSliderGesture | null>(null);
  const cancelledPointersRef = useRef<Set<number>>(new Set());
  const cancelledKeyRef = useRef<string | null>(null);
  const cancelledSlidersRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!studio) return;

    const cancelActive = () => {
      const g = gestureRef.current;
      if (!g) return false;
      gestureRef.current = null;
      cancelledSlidersRef.current.add(g.sliderId);
      if (g.mode === "pointer" && g.pointerId !== undefined) {
        cancelledPointersRef.current.add(g.pointerId);
      } else if (g.mode === "key" && g.key !== undefined) {
        cancelledKeyRef.current = g.key;
      }
      studio.cancelGesture(g.owner);
      return true;
    };

    const onPointerUp = (e: PointerEvent) => {
      if (cancelledPointersRef.current.delete(e.pointerId)) {
        cancelledSlidersRef.current.clear();
      }
      const g = gestureRef.current;
      if (!g || g.mode !== "pointer" || g.pointerId !== e.pointerId) return;
      gestureRef.current = null;
      cancelledSlidersRef.current.delete(g.sliderId);
      if (!studio.hasActiveGesture()) return;
      studio.endGesture(g.owner);
    };

    const onPointerCancel = (e: PointerEvent) => {
      const g = gestureRef.current;
      if (!g || g.mode !== "pointer" || g.pointerId !== e.pointerId) {
        cancelledPointersRef.current.add(e.pointerId);
        return;
      }
      cancelActive();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (cancelActive()) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    const onWindowBlur = () => {
      cancelActive();
    };

    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("pointercancel", onPointerCancel, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", onWindowBlur);
    return () => {
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", onPointerCancel, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", onWindowBlur);
    };
  }, [studio]);

  const sliderHandlers = (sliderId: string) => ({
    onPointerDown: (e: ReactPointerEvent<HTMLInputElement>) => {
      if (!studio || e.button !== 0) return;
      cancelledPointersRef.current.delete(e.pointerId);
      cancelledSlidersRef.current.delete(sliderId);
      if (studio.hasActiveGesture()) {
        e.preventDefault();
        return;
      }
      const owner = `${scope}:${clipId}:ptr:${sliderId}:${e.pointerId.toString()}`;
      if (studio.beginGesture(owner)) {
        gestureRef.current = {
          owner,
          sliderId,
          mode: "pointer",
          startInputValue: e.currentTarget.value,
          pointerId: e.pointerId,
        };
      }
    },
    onPointerUp: (e: ReactPointerEvent<HTMLInputElement>) => {
      cancelledPointersRef.current.delete(e.pointerId);
      const g = gestureRef.current;
      if (
        studio &&
        g &&
        g.sliderId === sliderId &&
        g.mode === "pointer" &&
        g.pointerId === e.pointerId
      ) {
        gestureRef.current = null;
        cancelledSlidersRef.current.delete(sliderId);
        studio.endGesture(g.owner);
      }
    },
    onLostPointerCapture: (e: ReactPointerEvent<HTMLInputElement>) => {
      const g = gestureRef.current;
      if (
        studio &&
        g &&
        g.sliderId === sliderId &&
        g.mode === "pointer" &&
        g.pointerId === e.pointerId
      ) {
        gestureRef.current = null;
        cancelledPointersRef.current.add(e.pointerId);
        cancelledSlidersRef.current.add(sliderId);
        studio.cancelGesture(g.owner);
      }
    },
    onKeyDown: (e: ReactKeyboardEvent<HTMLInputElement>) => {
      if (!studio || !SLIDER_KEYS.has(e.key)) return;
      if (e.repeat) {
        if (cancelledKeyRef.current === e.key) {
          e.preventDefault();
        }
        return;
      }
      if (cancelledKeyRef.current === e.key) {
        cancelledKeyRef.current = null;
      }
      cancelledSlidersRef.current.delete(sliderId);
      const owner = `${scope}:${clipId}:key:${sliderId}:${e.key}`;
      if (studio.beginGesture(owner)) {
        gestureRef.current = {
          owner,
          sliderId,
          mode: "key",
          startInputValue: e.currentTarget.value,
          key: e.key,
        };
      }
    },
    onKeyUp: (e: ReactKeyboardEvent<HTMLInputElement>) => {
      if (cancelledKeyRef.current === e.key) {
        cancelledKeyRef.current = null;
        cancelledSlidersRef.current.delete(sliderId);
        return;
      }
      const g = gestureRef.current;
      if (
        studio &&
        g &&
        g.sliderId === sliderId &&
        g.mode === "key" &&
        g.key === e.key
      ) {
        gestureRef.current = null;
        studio.endGesture(g.owner);
      }
    },
    onBlur: () => {
      const g = gestureRef.current;
      if (studio && g && g.sliderId === sliderId && g.mode === "key") {
        gestureRef.current = null;
        studio.endGesture(g.owner);
      }
    },
  });

  const applySliderCommand = (sliderId: string, command: DocumentCommand) => {
    if (!studio) return;
    if (cancelledSlidersRef.current.has(sliderId)) return;
    const g = gestureRef.current;
    if (g && g.sliderId === sliderId) {
      if (!studio.hasActiveGesture()) {
        gestureRef.current = null;
        cancelledSlidersRef.current.add(sliderId);
        if (g.mode === "pointer" && g.pointerId !== undefined) {
          cancelledPointersRef.current.add(g.pointerId);
        } else if (g.mode === "key" && g.key !== undefined) {
          cancelledKeyRef.current = g.key;
        }
        return;
      }
      studio.runGestureCommand(command, g.owner);
    } else {
      studio.runCommand(command);
    }
  };

  const isAtGestureStart = (sliderId: string, inputValue: string): boolean => {
    const g = gestureRef.current;
    return Boolean(
      g && g.sliderId === sliderId && g.startInputValue === inputValue,
    );
  };

  return { sliderHandlers, applySliderCommand, isAtGestureStart };
}
