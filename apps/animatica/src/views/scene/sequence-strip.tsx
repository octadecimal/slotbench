import {
  BLOCK_MIN_START_FROM_END_MS,
  SEQUENCE_SNAP_PX,
  SEQUENCE_SNAP_SECONDS,
  SEQUENCE_STEP_MS,
  blockLengthSliderRange,
  blockStartSliderRange,
  clampBlockStartMs,
  defaultBlockPlace,
  defaultNewBlockLengthMs,
  freeSequenceBlockId,
  roundToSequenceStepMs,
} from "@slotbench/animatica-document";
import type { Clip, Sequence } from "@slotbench/motion";
import { Button, IconButton } from "@slotbench/ui/button";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { StudioIcon } from "../../icons.tsx";
import { selectionKey } from "../../scene-model.ts";
import { useStudio } from "../../studio-context.tsx";
import { clipKindMeta } from "./clip-list.tsx";
import { formatSeconds } from "./format-sizes.ts";

const RULER_STEPS_SEC = [1, 2, 5, 10, 30] as const;

let measureCtx: CanvasRenderingContext2D | null | undefined;
function measureMarkerLabelPx(name: string): number {
  if (measureCtx === undefined && typeof document !== "undefined") {
    measureCtx = document.createElement("canvas").getContext("2d");
  }
  if (measureCtx) {
    measureCtx.font = "700 11px Inter, sans-serif";
    return Math.max(28, Math.ceil(measureCtx.measureText(name).width) + 16);
  }
  return Math.max(28, Math.ceil(name.length * 7.2) + 16);
}

interface PlacedMarker {
  readonly idx: number;
  readonly exactX: number;
  readonly flip: boolean;
  readonly compact: boolean;
  readonly displaced: boolean;
  readonly overlaps: boolean;
  readonly left: number;
  readonly width: number;
}

function computeMarkerLayout(
  markers: Sequence["markers"],
  sequenceLengthMs: number,
  trackWidthPx: number,
  compactHitWidthPx: number,
): ReadonlyMap<number, PlacedMarker> {
  const result = new Map<number, PlacedMarker>();
  if (markers.length === 0 || trackWidthPx <= 0 || sequenceLengthMs <= 0) {
    return result;
  }
  const sorted = markers
    .map((m, idx) => ({ m, idx }))
    .sort((a, b) => a.m.at - b.m.at || a.idx - b.idx);

  const items: {
    idx: number;
    exactX: number;
    flip: boolean;
    compact: boolean;
    displaced: boolean;
    left: number;
    right: number;
    width: number;
  }[] = [];

  for (const { m, idx } of sorted) {
    const exactX = (m.at / sequenceLengthMs) * trackWidthPx;
    const flip = m.at / sequenceLengthMs > 0.9;
    const fullW = measureMarkerLabelPx(m.name);
    const naturalLeft = flip ? exactX - fullW : exactX;
    const naturalRight = flip ? exactX : exactX + fullW;
    const prev = items[items.length - 1];
    if (prev && naturalLeft < prev.right + 2) {
      const width = compactHitWidthPx;
      const left = Math.ceil(Math.max(exactX, prev.right));
      const right = left + width;
      items.push({
        idx,
        exactX,
        flip,
        compact: true,
        displaced: true,
        left,
        right,
        width,
      });
    } else {
      items.push({
        idx,
        exactX,
        flip,
        compact: false,
        displaced: false,
        left: naturalLeft,
        right: naturalRight,
        width: fullW,
      });
    }
  }

  // If the rightmost marker(s) would leave the lane, shift the touching group left.
  const last = items[items.length - 1];
  if (last && last.right > trackWidthPx) {
    const shift = Math.min(last.right - trackWidthPx, last.left);
    last.left = Math.max(0, Math.floor(last.left - shift));
    last.right = last.left + last.width;
    last.displaced = true;
    for (let i = items.length - 2; i >= 0; i -= 1) {
      const cur = items[i];
      const next = items[i + 1];
      if (!cur || !next) continue;
      if (cur.right > next.left) {
        const pull = Math.min(cur.right - next.left, cur.left);
        cur.left = Math.max(0, Math.floor(cur.left - pull));
        cur.right = cur.left + cur.width;
        cur.displaced = true;
      }
    }
  }

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item) continue;
    const prev = i > 0 ? items[i - 1] : undefined;
    const next = i + 1 < items.length ? items[i + 1] : undefined;
    const overlaps =
      (prev !== undefined && item.left < prev.right - 0.5) ||
      (next !== undefined && next.left < item.right - 0.5);
    result.set(item.idx, {
      idx: item.idx,
      exactX: item.exactX,
      flip: item.flip,
      compact: item.compact,
      displaced: item.displaced,
      overlaps,
      left: item.left,
      width: item.width,
    });
  }
  return result;
}

function pickRulerStepSec(lengthMs: number, widthPx: number): number {
  const lengthSec = lengthMs / 1000;
  const minLabelGapPx = 44;
  for (const step of RULER_STEPS_SEC) {
    const pxPerStep = (step / Math.max(0.1, lengthSec)) * widthPx;
    if (pxPerStep >= minLabelGapPx) return step;
  }
  return 30;
}

function snapToMarkerMs(
  rawMs: number,
  markers: Sequence["markers"],
  sequenceLengthMs: number,
  trackWidthPx: number,
): number {
  const pxThresholdMs =
    trackWidthPx > 0 ? (SEQUENCE_SNAP_PX / trackWidthPx) * sequenceLengthMs : 0;
  const thresholdMs = Math.max(SEQUENCE_SNAP_SECONDS * 1000, pxThresholdMs);
  let bestAt: number | null = null;
  let bestDist = Infinity;
  for (const m of markers) {
    const dist = Math.abs(m.at - rawMs);
    if (dist <= thresholdMs && dist < bestDist) {
      bestDist = dist;
      bestAt = m.at;
    }
  }
  return bestAt !== null ? bestAt : roundToSequenceStepMs(rawMs);
}

interface ActiveDrag {
  readonly kind: "block" | "grip" | "marker" | "scrub";
  readonly blockId?: string;
  readonly blockStartMs?: number;
  readonly markerIndex?: number;
  readonly pointerId: number;
  readonly startX: number;
  readonly startValueMs: number;
  readonly trackLeft: number;
  readonly trackWidth: number;
  readonly owner: string;
  readonly targetEl: HTMLElement;
  moved: boolean;
}

export function SequenceStrip() {
  const studio = useStudio();
  const sequence = studio?.openSequence;

  const [addOpenAtMs, setAddOpenAtMs] = useState<number | null>(null);
  const [rulerWidth, setRulerWidth] = useState(600);
  const [compactHitWidthPx, setCompactHitWidthPx] = useState(() =>
    typeof window !== "undefined" &&
    (window.innerWidth <= 760 || window.matchMedia("(pointer: coarse)").matches)
      ? 24
      : 12,
  );
  const [hoveredMarkerIdx, setHoveredMarkerIdx] = useState<number | null>(null);
  const [focusedMarkerIdx, setFocusedMarkerIdx] = useState<number | null>(null);
  const [draggingMarkerIdx, setDraggingMarkerIdx] = useState<number | null>(
    null,
  );

  const trackRef = useRef<HTMLDivElement | null>(null);
  const rulerRef = useRef<HTMLDivElement | null>(null);
  const playheadRef = useRef<HTMLDivElement | null>(null);
  const timeSliderRef = useRef<HTMLInputElement | null>(null);
  const addButtonRef = useRef<HTMLButtonElement | null>(null);
  const addDialogRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<ActiveDrag | null>(null);
  const keyGestureRef = useRef<{
    readonly owner: string;
    readonly key: string;
    readonly element: HTMLElement;
  } | null>(null);
  const suppressedClickElRef = useRef<HTMLElement | null>(null);
  const pendingFocusBlockIdRef = useRef<string | null>(null);

  const closeAddDialog = () => {
    setAddOpenAtMs(null);
    addButtonRef.current?.focus();
  };

  useEffect(() => {
    const updateHitWidth = () => {
      const wide =
        window.innerWidth <= 760 ||
        window.matchMedia("(pointer: coarse)").matches;
      setCompactHitWidthPx(wide ? 24 : 12);
    };
    updateHitWidth();
    window.addEventListener("resize", updateHitWidth);
    return () => {
      window.removeEventListener("resize", updateHitWidth);
    };
  }, []);

  const seqLengthMs = sequence?.length ?? 5000;
  const markerLayout = useMemo(
    () =>
      computeMarkerLayout(
        sequence?.markers ?? [],
        seqLengthMs,
        rulerWidth,
        compactHitWidthPx,
      ),
    [sequence?.markers, seqLengthMs, rulerWidth, compactHitWidthPx],
  );

  // Measure ruler width so tick labels never overlap.
  useEffect(() => {
    const el = rulerRef.current;
    if (!el) return;
    const update = () => {
      const w = el.clientWidth;
      if (w > 0) setRulerWidth(w);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, [sequence?.id]);

  // Close Add dialog when sequence changes or unmounts.
  useEffect(() => {
    setAddOpenAtMs(null);
  }, [sequence?.id]);

  // Position desktop popover near "+ Add clip".
  useEffect(() => {
    if (addOpenAtMs === null) return;
    const updatePos = () => {
      const dialog = addDialogRef.current;
      const btn = addButtonRef.current;
      if (!dialog || !btn) return;
      if (window.matchMedia("(max-width: 760px)").matches) {
        dialog.style.right = "";
        dialog.style.bottom = "";
        return;
      }
      const r = btn.getBoundingClientRect();
      dialog.style.right = `${Math.max(8, window.innerWidth - r.right).toString()}px`;
      dialog.style.bottom = `${Math.max(8, window.innerHeight - r.top + 6).toString()}px`;
    };
    updatePos();
    window.addEventListener("resize", updatePos);
    return () => {
      window.removeEventListener("resize", updatePos);
    };
  }, [addOpenAtMs]);

  // Close Add dialog on Escape, move focus into it on open, and trap Tab inside it.
  useEffect(() => {
    if (addOpenAtMs === null) return;
    const dialog = addDialogRef.current;
    if (dialog) {
      const firstClipBtn = dialog.querySelector<HTMLButtonElement>(
        ".addb button:not(:disabled)",
      );
      const closeBtn = dialog.querySelector<HTMLButtonElement>(
        'button[aria-label="Close"]',
      );
      (firstClipBtn ?? closeBtn)?.focus();
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeAddDialog();
        return;
      }
      if (e.key === "Tab" && addDialogRef.current) {
        const focusables = Array.from(
          addDialogRef.current.querySelectorAll<HTMLElement>(
            'button:not(:disabled), [href], input:not(:disabled), [tabindex]:not([tabindex="-1"])',
          ),
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (!first || !last) return;
        const active = document.activeElement;
        if (e.shiftKey) {
          if (active === first || !addDialogRef.current.contains(active)) {
            e.preventDefault();
            last.focus();
          }
        } else if (active === last || !addDialogRef.current.contains(active)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [addOpenAtMs]);

  // Move focus to newly added block after Add dialog closes.
  useEffect(() => {
    const targetId = pendingFocusBlockIdRef.current;
    if (!targetId || addOpenAtMs !== null) return;
    const btn = document.querySelector<HTMLButtonElement>(
      `.seq-strip .blk[data-block-id="${CSS.escape(targetId)}"]`,
    );
    if (btn) {
      pendingFocusBlockIdRef.current = null;
      btn.focus();
    }
  }, [addOpenAtMs, sequence?.blocks]);

  // Update playhead and Time slider via direct DOM writes without React re-renders per frame.
  useEffect(() => {
    if (!studio || !sequence) return;
    let rafId = 0;
    const updatePlayhead = () => {
      const ph = playheadRef.current;
      const track = trackRef.current;
      const slider = timeSliderRef.current;
      if (ph && track) {
        const liveMs = studio.getSequenceTimeMs();
        const tMs = liveMs !== null ? liveMs : studio.sequenceTimeMsRef.current;
        if (liveMs !== null) {
          studio.sequenceTimeMsRef.current = liveMs;
        }
        if (tMs <= sequence.length) {
          const x = (tMs / sequence.length) * track.clientWidth;
          ph.style.display = "";
          ph.style.transform = `translateX(${x.toFixed(2)}px)`;
          if (slider) {
            const clamped = Math.round(
              Math.max(0, Math.min(sequence.length, tMs)),
            );
            const str = clamped.toString();
            if (slider.value !== str) slider.value = str;
            slider.setAttribute(
              "aria-valuetext",
              `${(clamped / 1000).toFixed(2)} seconds`,
            );
          }
        } else {
          ph.style.display = "none";
        }
      }
      rafId = requestAnimationFrame(updatePlayhead);
    };
    rafId = requestAnimationFrame(updatePlayhead);
    return () => {
      cancelAnimationFrame(rafId);
    };
  }, [sequence, studio]);

  // Clear local strip drag/key tracking when Escape or blur cancels a gesture.
  useEffect(() => {
    const clearLocal = (e: KeyboardEvent) => {
      if (e.key === "Escape" && (dragRef.current || keyGestureRef.current)) {
        dragRef.current = null;
        keyGestureRef.current = null;
        setDraggingMarkerIdx(null);
      }
    };
    const clearOnBlur = () => {
      dragRef.current = null;
      keyGestureRef.current = null;
      setDraggingMarkerIdx(null);
    };
    window.addEventListener("keydown", clearLocal, true);
    window.addEventListener("blur", clearOnBlur);
    return () => {
      window.removeEventListener("keydown", clearLocal, true);
      window.removeEventListener("blur", clearOnBlur);
    };
  }, []);

  const rulerTicks = useMemo(() => {
    const stepSec = pickRulerStepSec(seqLengthMs, rulerWidth);
    const totalSec = seqLengthMs / 1000;
    const ticks: number[] = [];
    for (let s = 0; s < totalSec - 0.001; s += stepSec) {
      ticks.push(s);
    }
    return ticks;
  }, [rulerWidth, seqLengthMs]);

  if (!studio || !sequence) return null;

  const {
    docState,
    analysis,
    layout,
    selectedBlockId,
    selectBlock,
    runCommand,
    beginGesture,
    hasActiveGesture,
    runGestureCommand,
    endGesture,
    cancelGesture,
    seekSequence,
    getSequenceTimeMs,
    sequenceTimeMsRef,
  } = studio;

  const clipById = new Map<string, Clip>(
    (docState.motion?.clips ?? []).map((c) => [c.id, c]),
  );
  const itemNameByKey = new Map(analysis.items.map((it) => [it.key, it.name]));

  const syncTimeSliderDom = (ms: number) => {
    const slider = timeSliderRef.current;
    if (!slider) return;
    const clamped = Math.round(Math.max(0, Math.min(sequence.length, ms)));
    slider.value = clamped.toString();
    slider.setAttribute(
      "aria-valuetext",
      `${(clamped / 1000).toFixed(2)} seconds`,
    );
  };

  const currentLineMs = () => {
    const liveMs = getSequenceTimeMs();
    const t = liveMs !== null ? liveMs : sequenceTimeMsRef.current;
    return Math.max(0, Math.min(sequence.length, t));
  };

  const handleRulerPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || dragRef.current) return;
    const track = trackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(
      0,
      Math.min(1, (e.clientX - rect.left) / rect.width),
    );
    const timeMs = roundToSequenceStepMs(ratio * sequence.length);
    syncTimeSliderDom(timeMs);
    seekSequence(timeMs);
    dragRef.current = {
      kind: "scrub",
      pointerId: e.pointerId,
      startX: e.clientX,
      startValueMs: timeMs,
      trackLeft: rect.left,
      trackWidth: rect.width,
      owner: `scrub:${e.pointerId.toString()}`,
      targetEl: e.currentTarget,
      moved: true,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleBlockPointerDown = (
    e: ReactPointerEvent<HTMLButtonElement>,
    block: Sequence["blocks"][number],
  ) => {
    if (e.button !== 0 || dragRef.current || hasActiveGesture()) return;
    const track = trackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    dragRef.current = {
      kind: "block",
      blockId: block.id,
      pointerId: e.pointerId,
      startX: e.clientX,
      startValueMs: block.start,
      trackLeft: rect.left,
      trackWidth: rect.width,
      owner: `ptr:${e.pointerId.toString()}:blk:${block.id}`,
      targetEl: e.currentTarget,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleGripPointerDown = (
    e: ReactPointerEvent<HTMLButtonElement>,
    block: Sequence["blocks"][number],
  ) => {
    if (e.button !== 0 || dragRef.current || hasActiveGesture()) return;
    const track = trackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    dragRef.current = {
      kind: "grip",
      blockId: block.id,
      blockStartMs: block.start,
      pointerId: e.pointerId,
      startX: e.clientX,
      startValueMs: Math.min(block.length, sequence.length - block.start),
      trackLeft: rect.left,
      trackWidth: rect.width,
      owner: `ptr:${e.pointerId.toString()}:len:${block.id}`,
      targetEl: e.currentTarget,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleMarkerPointerDown = (
    e: ReactPointerEvent<HTMLButtonElement>,
    markerIndex: number,
    atMs: number,
  ) => {
    if (e.button !== 0 || dragRef.current || hasActiveGesture()) return;
    const track = trackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    setDraggingMarkerIdx(markerIndex);
    dragRef.current = {
      kind: "marker",
      markerIndex,
      pointerId: e.pointerId,
      startX: e.clientX,
      startValueMs: atMs,
      trackLeft: rect.left,
      trackWidth: rect.width,
      owner: `ptr:${e.pointerId.toString()}:mk:${markerIndex.toString()}`,
      targetEl: e.currentTarget,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    if (drag.kind === "scrub") {
      const ratio = Math.max(
        0,
        Math.min(1, (e.clientX - drag.trackLeft) / drag.trackWidth),
      );
      const timeMs = roundToSequenceStepMs(ratio * sequence.length);
      syncTimeSliderDom(timeMs);
      seekSequence(timeMs);
      return;
    }
    if (!drag.moved) {
      if (Math.abs(e.clientX - drag.startX) <= 3) return;
      if (!beginGesture(drag.owner)) {
        dragRef.current = null;
        return;
      }
      drag.moved = true;
    } else if (!hasActiveGesture()) {
      dragRef.current = null;
      return;
    }
    const deltaMs =
      drag.trackWidth > 0
        ? ((e.clientX - drag.startX) / drag.trackWidth) * sequence.length
        : 0;
    const committedSeqFound = docState.committedMotion?.clips.find(
      (c) => c.id === sequence.id && c.kind === "sequence",
    );
    const committedSeq =
      committedSeqFound?.kind === "sequence" ? committedSeqFound : sequence;

    if (drag.kind === "block" && drag.blockId) {
      const rawStart = drag.startValueMs + deltaMs;
      const snapped = snapToMarkerMs(
        rawStart,
        sequence.markers,
        sequence.length,
        drag.trackWidth,
      );
      const committedBlk =
        committedSeq.blocks.find((b) => b.id === drag.blockId) ??
        sequence.blocks.find((b) => b.id === drag.blockId);
      const startRange = committedBlk
        ? blockStartSliderRange(committedSeq, committedBlk)
        : {
            min: 0,
            max: Math.max(0, sequence.length - BLOCK_MIN_START_FROM_END_MS),
          };
      const clamped = Math.max(
        startRange.min,
        Math.min(startRange.max, snapped),
      );
      selectBlock(drag.blockId);
      runGestureCommand(
        {
          kind: "move-sequence-block",
          clipId: sequence.id,
          blockId: drag.blockId,
          start: clamped,
        },
        drag.owner,
      );
    } else if (
      drag.kind === "grip" &&
      drag.blockId &&
      drag.blockStartMs !== undefined
    ) {
      const rawEnd = drag.blockStartMs + drag.startValueMs + deltaMs;
      const snappedEnd = snapToMarkerMs(
        rawEnd,
        sequence.markers,
        sequence.length,
        drag.trackWidth,
      );
      const committedBlk =
        committedSeq.blocks.find((b) => b.id === drag.blockId) ??
        sequence.blocks.find((b) => b.id === drag.blockId);
      const lenRange = committedBlk
        ? blockLengthSliderRange(committedSeq, committedBlk)
        : { min: 100, max: Math.max(100, sequence.length - drag.blockStartMs) };
      const maxLen = Math.min(
        lenRange.max,
        sequence.length - drag.blockStartMs,
      );
      const nextLen = Math.max(
        lenRange.min,
        Math.min(maxLen, snappedEnd - drag.blockStartMs),
      );
      runGestureCommand(
        {
          kind: "resize-sequence-block",
          clipId: sequence.id,
          blockId: drag.blockId,
          length: nextLen,
        },
        drag.owner,
      );
    } else if (drag.kind === "marker" && drag.markerIndex !== undefined) {
      const rawAt = roundToSequenceStepMs(drag.startValueMs + deltaMs);
      const nextAt = Math.max(0, Math.min(sequence.length, rawAt));
      runGestureCommand(
        {
          kind: "move-sequence-marker",
          clipId: sequence.id,
          markerIndex: drag.markerIndex,
          at: nextAt,
        },
        drag.owner,
      );
    }
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    if (drag.kind === "marker") setDraggingMarkerIdx(null);
    if (drag.kind !== "scrub" && drag.moved) {
      const draggedEl = drag.targetEl;
      suppressedClickElRef.current = draggedEl;
      requestAnimationFrame(() => {
        if (suppressedClickElRef.current === draggedEl) {
          suppressedClickElRef.current = null;
        }
      });
      endGesture(drag.owner);
    }
  };

  const handlePointerCancel = (e: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    if (drag.kind === "marker") setDraggingMarkerIdx(null);
    if (drag.kind !== "scrub" && drag.moved) {
      cancelGesture(drag.owner);
    }
  };

  const handleLostPointerCapture = (e: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    if (drag.kind === "marker") setDraggingMarkerIdx(null);
    if (drag.kind !== "scrub" && drag.moved) {
      cancelGesture(drag.owner);
    }
  };

  const beginOrContinueKeyGesture = (
    e: ReactKeyboardEvent<HTMLButtonElement>,
    ownerPrefix: string,
  ): string | null => {
    const owner = `${ownerPrefix}:${e.key}`;
    if (!e.repeat) {
      if (hasActiveGesture()) return null;
      if (!beginGesture(owner)) return null;
      keyGestureRef.current = { owner, key: e.key, element: e.currentTarget };
      return owner;
    }
    const g = keyGestureRef.current;
    if (
      !g ||
      g.key !== e.key ||
      g.element !== e.currentTarget ||
      !hasActiveGesture()
    ) {
      return null;
    }
    return g.owner;
  };

  const finishKeyGesture = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    const g = keyGestureRef.current;
    if (g && g.key === e.key && g.element === e.currentTarget) {
      keyGestureRef.current = null;
      endGesture(g.owner);
    }
  };

  const finishKeyGestureOnBlur = (el: HTMLElement) => {
    const g = keyGestureRef.current;
    if (g && g.element === el) {
      keyGestureRef.current = null;
      endGesture(g.owner);
    }
  };

  const handleBlockKeyDown = (
    e: ReactKeyboardEvent<HTMLButtonElement>,
    block: Sequence["blocks"][number],
  ) => {
    const delta =
      e.key === "ArrowLeft" || e.key === "ArrowUp"
        ? -SEQUENCE_STEP_MS
        : e.key === "ArrowRight" || e.key === "ArrowDown"
          ? SEQUENCE_STEP_MS
          : 0;
    if (delta === 0) return;
    e.preventDefault();
    const owner = beginOrContinueKeyGesture(e, `key-blk-${block.id}`);
    if (!owner) return;
    const committedSeqFound = docState.committedMotion?.clips.find(
      (c) => c.id === sequence.id && c.kind === "sequence",
    );
    const committedSeq =
      committedSeqFound?.kind === "sequence" ? committedSeqFound : sequence;
    const committedBlk =
      committedSeq.blocks.find((b) => b.id === block.id) ?? block;
    const startRange = blockStartSliderRange(committedSeq, committedBlk);
    const nextStart = Math.max(
      startRange.min,
      Math.min(startRange.max, block.start + delta),
    );
    selectBlock(block.id);
    runGestureCommand(
      {
        kind: "move-sequence-block",
        clipId: sequence.id,
        blockId: block.id,
        start: nextStart,
      },
      owner,
    );
  };

  const handleGripKeyDown = (
    e: ReactKeyboardEvent<HTMLButtonElement>,
    block: Sequence["blocks"][number],
  ) => {
    const delta =
      e.key === "ArrowLeft" || e.key === "ArrowUp"
        ? -SEQUENCE_STEP_MS
        : e.key === "ArrowRight" || e.key === "ArrowDown"
          ? SEQUENCE_STEP_MS
          : 0;
    if (delta === 0) return;
    e.preventDefault();
    const owner = beginOrContinueKeyGesture(e, `key-len-${block.id}`);
    if (!owner) return;
    const committedSeqFound = docState.committedMotion?.clips.find(
      (c) => c.id === sequence.id && c.kind === "sequence",
    );
    const committedSeq =
      committedSeqFound?.kind === "sequence" ? committedSeqFound : sequence;
    const committedBlk =
      committedSeq.blocks.find((b) => b.id === block.id) ?? block;
    const lenRange = blockLengthSliderRange(committedSeq, committedBlk);
    const maxLen = Math.min(lenRange.max, sequence.length - block.start);
    const visibleLen = Math.min(block.length, maxLen);
    const nextLen = Math.max(
      lenRange.min,
      Math.min(maxLen, visibleLen + delta),
    );
    runGestureCommand(
      {
        kind: "resize-sequence-block",
        clipId: sequence.id,
        blockId: block.id,
        length: nextLen,
      },
      owner,
    );
  };

  const handleMarkerKeyDown = (
    e: ReactKeyboardEvent<HTMLButtonElement>,
    markerIndex: number,
    atMs: number,
  ) => {
    const delta =
      e.key === "ArrowLeft" || e.key === "ArrowUp"
        ? -SEQUENCE_STEP_MS
        : e.key === "ArrowRight" || e.key === "ArrowDown"
          ? SEQUENCE_STEP_MS
          : 0;
    if (delta === 0) return;
    e.preventDefault();
    const owner = beginOrContinueKeyGesture(
      e,
      `key-mk-${markerIndex.toString()}`,
    );
    if (!owner) return;
    const nextAt = Math.max(0, Math.min(sequence.length, atMs + delta));
    runGestureCommand(
      {
        kind: "move-sequence-marker",
        clipId: sequence.id,
        markerIndex,
        at: nextAt,
      },
      owner,
    );
  };

  // Group available non-sequence clips by scene item for "+ Add clip".
  const addGroups = analysis.items
    .map((item) => ({
      item,
      clips: item.clips.map((c) => c.clip).filter((c) => c.kind !== "sequence"),
    }))
    .filter((g) => g.clips.length > 0);

  const openAddDialog = () => {
    if (addOpenAtMs !== null) {
      setAddOpenAtMs(null);
      return;
    }
    const lineMs = roundToSequenceStepMs(currentLineMs());
    const startMs = clampBlockStartMs(lineMs, sequence.length);
    setAddOpenAtMs(startMs);
  };

  const addClipBlock = (targetClip: Clip) => {
    if (addOpenAtMs === null) return;
    const blockId = freeSequenceBlockId(sequence);
    const place = defaultBlockPlace(docState.scene, targetClip, layout);
    const length = defaultNewBlockLengthMs(
      targetClip,
      addOpenAtMs,
      sequence.length,
    );
    const res = runCommand({
      kind: "add-sequence-block",
      clipId: sequence.id,
      blockId,
      targetClipId: targetClip.id,
      start: addOpenAtMs,
      length,
      ...(place !== undefined ? { place } : {}),
    });
    if (res.ok) {
      pendingFocusBlockIdRef.current = blockId;
      selectBlock(blockId);
      setAddOpenAtMs(null);
    }
  };

  const maxRowHeight = "seq-scroll";

  return (
    <div className="seq-strip">
      <div className="sh">
        <b>{sequence.name}</b>
        <span>{formatSeconds(sequence.length)}</span>
        <span className="opt">· Each row is one clip</span>
        <Button
          ref={addButtonRef}
          type="button"
          size="small"
          variant="secondary"
          aria-haspopup="dialog"
          aria-expanded={addOpenAtMs !== null}
          onClick={openAddDialog}
        >
          <StudioIcon name="plus" />
          Add clip
        </Button>
      </div>
      <div className="seqwrap">
        <div className="seq seq-head">
          <span />
          <div
            ref={rulerRef}
            className="ruler"
            onPointerDown={handleRulerPointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerCancel}
            onLostPointerCapture={handleLostPointerCapture}
          >
            {rulerTicks.map((s) => (
              <i
                key={s}
                style={{
                  left: `${(((s * 1000) / sequence.length) * 100).toFixed(4)}%`,
                }}
              >
                {s} s
              </i>
            ))}
            <input
              ref={timeSliderRef}
              type="range"
              className="sr-only seq-time-slider"
              aria-label="Time"
              min={0}
              max={sequence.length}
              step={SEQUENCE_STEP_MS}
              defaultValue={0}
              onChange={(e) => {
                const nextMs = Number(e.target.value);
                syncTimeSliderDom(nextMs);
                seekSequence(nextMs);
              }}
            />
          </div>
        </div>
        <div className={`seq ${maxRowHeight}`}>
          {sequence.blocks.length === 0 ? (
            <>
              <span className="ln" />
              <div className="lane nolane">
                No clips yet. Add the first one, then drag it where it should
                start.
              </div>
            </>
          ) : (
            sequence.blocks.map((block) => {
              const targetClip = clipById.get(block.clipId);
              const isFaultyTarget =
                !targetClip || targetClip.kind === "sequence";
              const meta = isFaultyTarget
                ? { label: "Faulty", icon: "warn" as const }
                : clipKindMeta(targetClip.kind);
              const subjectLabel = !targetClip
                ? "The scene"
                : targetClip.kind === "movement"
                  ? (itemNameByKey.get(selectionKey(targetClip.target)) ??
                    targetClip.target.id)
                  : "The scene";
              const clipLabel = targetClip ? targetClip.name : "missing clip";
              const visibleLen = Math.min(
                block.length,
                Math.max(
                  BLOCK_MIN_START_FROM_END_MS,
                  sequence.length - block.start,
                ),
              );
              const trackW = Math.max(1, rulerWidth);
              const rawLeftPx = (block.start / sequence.length) * trackW;
              const rawWidthPx = (visibleLen / sequence.length) * trackW;
              const drawnWidthPx = Math.min(trackW, Math.max(24, rawWidthPx));
              const drawnLeftPx = Math.max(
                0,
                Math.min(rawLeftPx, trackW - drawnWidthPx),
              );
              const drawnRightPx = drawnLeftPx + drawnWidthPx;
              const isNarrow = drawnWidthPx < 40;
              const outsideGripW = 20;
              const canFitRight = drawnRightPx + outsideGripW <= trackW;
              const canFitLeft = drawnLeftPx >= outsideGripW;
              const gripOutRight = isNarrow && (canFitRight || !canFitLeft);
              const gripOutLeft = isNarrow && !gripOutRight;
              const isSelected = selectedBlockId === block.id;

              return (
                <div className="seq-row" key={block.id}>
                  <span className="ln">
                    <StudioIcon name={meta.icon} className="ic" />
                    <span className="ln-name">{subjectLabel}</span>
                  </span>
                  <div className="lane">
                    <button
                      type="button"
                      data-block-id={block.id}
                      className={isFaultyTarget ? "blk blk-warn" : "blk"}
                      aria-pressed={isSelected}
                      aria-label={`${subjectLabel}, ${clipLabel}, starts at ${(block.start / 1000).toFixed(2)} seconds. Arrow keys move it`}
                      style={{
                        left: `${drawnLeftPx.toFixed(2)}px`,
                        width: `${drawnWidthPx.toFixed(2)}px`,
                      }}
                      onPointerDown={(e) => {
                        handleBlockPointerDown(e, block);
                      }}
                      onPointerMove={handlePointerMove}
                      onPointerUp={handlePointerUp}
                      onPointerCancel={handlePointerCancel}
                      onLostPointerCapture={handleLostPointerCapture}
                      onKeyDown={(e) => {
                        handleBlockKeyDown(e, block);
                      }}
                      onKeyUp={finishKeyGesture}
                      onBlur={(e) => {
                        finishKeyGestureOnBlur(e.currentTarget);
                      }}
                      onClick={(e) => {
                        if (
                          e.detail > 0 &&
                          suppressedClickElRef.current === e.currentTarget
                        ) {
                          suppressedClickElRef.current = null;
                          return;
                        }
                        selectBlock(block.id);
                      }}
                    >
                      <StudioIcon name={meta.icon} className="ic" />
                      <span>{clipLabel}</span>
                    </button>
                    {isSelected ? (
                      <button
                        type="button"
                        className={[
                          "grip",
                          gripOutRight ? "grip-out-right" : undefined,
                          gripOutLeft ? "grip-out-left" : undefined,
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        role="slider"
                        aria-label={`${subjectLabel}, ${clipLabel}, lasts`}
                        aria-valuemin={0.1}
                        aria-valuemax={Number(
                          ((sequence.length - block.start) / 1000).toFixed(2),
                        )}
                        aria-valuenow={Number(
                          (
                            Math.min(
                              block.length,
                              sequence.length - block.start,
                            ) / 1000
                          ).toFixed(2),
                        )}
                        aria-valuetext={`${(
                          Math.min(
                            block.length,
                            sequence.length - block.start,
                          ) / 1000
                        ).toFixed(2)} seconds`}
                        style={{
                          left: `${(gripOutLeft ? drawnLeftPx : drawnRightPx).toFixed(2)}px`,
                        }}
                        onPointerDown={(e) => {
                          handleGripPointerDown(e, block);
                        }}
                        onPointerMove={handlePointerMove}
                        onPointerUp={handlePointerUp}
                        onPointerCancel={handlePointerCancel}
                        onLostPointerCapture={handleLostPointerCapture}
                        onKeyDown={(e) => {
                          handleGripKeyDown(e, block);
                        }}
                        onKeyUp={finishKeyGesture}
                        onBlur={(e) => {
                          finishKeyGestureOnBlur(e.currentTarget);
                        }}
                      />
                    ) : null}
                  </div>
                </div>
              );
            })
          )}
        </div>
        <div className="overl" ref={trackRef}>
          {sequence.markers.map((marker, idx) => {
            const pct = (marker.at / sequence.length) * 100;
            const placed = markerLayout.get(idx);
            const flip = placed?.flip ?? marker.at / sequence.length > 0.9;
            const isActive =
              hoveredMarkerIdx === idx ||
              focusedMarkerIdx === idx ||
              draggingMarkerIdx === idx;
            const isCompact = placed?.compact ?? false;
            const classes = [
              "mark",
              flip ? "flip" : undefined,
              isCompact ? "compact" : undefined,
              isActive && placed?.overlaps ? "active" : undefined,
            ]
              .filter(Boolean)
              .join(" ");
            const borderOffset = flip ? 0 : 1.5;
            const btnStyle: CSSProperties | undefined =
              isCompact && placed
                ? {
                    left: `${(placed.left - placed.exactX - borderOffset).toFixed(2)}px`,
                    right: "auto",
                    width: `${placed.width.toString()}px`,
                  }
                : placed?.displaced
                  ? {
                      left: `${(placed.left - placed.exactX - borderOffset).toFixed(2)}px`,
                      right: "auto",
                    }
                  : undefined;
            return (
              <div
                key={`${idx.toString()}:${marker.name}`}
                className={classes}
                style={{ left: `${pct.toFixed(4)}%` }}
              >
                <button
                  type="button"
                  style={btnStyle}
                  aria-label={`Marker ${marker.name} at ${(marker.at / 1000).toFixed(2)} seconds. Arrow keys move it`}
                  onPointerEnter={(e) => {
                    if (e.pointerType !== "touch") setHoveredMarkerIdx(idx);
                  }}
                  onPointerLeave={(e) => {
                    if (e.pointerType !== "touch") {
                      setHoveredMarkerIdx((prev) =>
                        prev === idx ? null : prev,
                      );
                    }
                  }}
                  onFocus={() => {
                    setFocusedMarkerIdx(idx);
                  }}
                  onBlur={(e) => {
                    setFocusedMarkerIdx((prev) => (prev === idx ? null : prev));
                    finishKeyGestureOnBlur(e.currentTarget);
                  }}
                  onPointerDown={(e) => {
                    handleMarkerPointerDown(e, idx, marker.at);
                  }}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                  onPointerCancel={handlePointerCancel}
                  onLostPointerCapture={handleLostPointerCapture}
                  onKeyDown={(e) => {
                    handleMarkerKeyDown(e, idx, marker.at);
                  }}
                  onKeyUp={finishKeyGesture}
                >
                  <span className="mk-flag" aria-hidden="true" />
                  <span className="mk-lbl">{marker.name}</span>
                </button>
              </div>
            );
          })}
          {(() => {
            const activeIdx =
              draggingMarkerIdx ?? focusedMarkerIdx ?? hoveredMarkerIdx;
            if (activeIdx === null) return null;
            const activeMarker = sequence.markers[activeIdx];
            const placed = markerLayout.get(activeIdx);
            if (!activeMarker || !placed || !placed.compact) return null;
            const labelW = measureMarkerLabelPx(activeMarker.name);
            const popLeft = Math.max(
              0,
              Math.min(placed.left, Math.max(0, rulerWidth - labelW)),
            );
            return (
              <span
                className="mk-pop"
                aria-hidden="true"
                style={{ left: `${popLeft.toFixed(2)}px` }}
              >
                {activeMarker.name}
              </span>
            );
          })()}
          <div ref={playheadRef} className="play" />
        </div>
      </div>

      {addOpenAtMs !== null ? (
        <div className="seq-add">
          <div className="addscr" onClick={closeAddDialog} />
          <div
            ref={addDialogRef}
            className="addl"
            role="dialog"
            aria-label="Add a clip"
          >
            <div className="addh">
              <b>Add a clip</b>
              <span className="muted">
                Starts at {(addOpenAtMs / 1000).toFixed(2)} s, where the line is
              </span>
              <IconButton
                type="button"
                size="small"
                label="Close"
                onClick={closeAddDialog}
              >
                <StudioIcon name="x" />
              </IconButton>
            </div>
            <div className="addb">
              {addGroups.length === 0 ? (
                <p className="add-empty">
                  No clips yet. Make one for an element first.
                </p>
              ) : (
                addGroups.map((group) => (
                  <div
                    key={group.item.key}
                    className="addg"
                    role="group"
                    aria-label={group.item.name}
                  >
                    <span className="eyebrow">{group.item.name}</span>
                    {group.clips.map((c) => {
                      const meta = clipKindMeta(c.kind);
                      const already = sequence.blocks.some(
                        (b) => b.clipId === c.id,
                      );
                      const dur = defaultNewBlockLengthMs(
                        c,
                        0,
                        sequence.length,
                      );
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => {
                            addClipBlock(c);
                          }}
                        >
                          <StudioIcon name={meta.icon} className="ic" />
                          <span>{c.name}</span>
                          <small>
                            {already ? "already here · " : ""}
                            {formatSeconds(dur)}
                          </small>
                        </button>
                      );
                    })}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
