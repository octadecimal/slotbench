import {
  BLOCK_MIN_LENGTH_MS,
  BLOCK_MIN_START_FROM_END_MS,
  SEQUENCE_SNAP_PX,
  SEQUENCE_SNAP_SECONDS,
  SEQUENCE_STEP_MS,
  clampBlockStartMs,
  defaultBlockPlace,
  defaultNewBlockLengthMs,
  freeSequenceBlockId,
  roundToSequenceStepMs,
} from "@slotbench/animatica-document";
import type { Clip, Sequence } from "@slotbench/motion";
import { Button, IconButton } from "@slotbench/ui/button";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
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
    return Math.ceil(measureCtx.measureText(name).width) + 12;
  }
  return Math.ceil(name.length * 7) + 12;
}

function computeCompactMarkerIndices(
  markers: Sequence["markers"],
  sequenceLengthMs: number,
  trackWidthPx: number,
): ReadonlySet<number> {
  if (markers.length <= 1 || trackWidthPx <= 0 || sequenceLengthMs <= 0) {
    return new Set();
  }
  const sorted = markers
    .map((m, idx) => ({ m, idx }))
    .sort((a, b) => a.m.at - b.m.at || a.idx - b.idx);
  const compact = new Set<number>();
  let lastRight = -Infinity;
  for (const { m, idx } of sorted) {
    const x = (m.at / sequenceLengthMs) * trackWidthPx;
    const width = measureMarkerLabelPx(m.name);
    const flip = m.at / sequenceLengthMs > 0.9;
    const left = flip ? x - width : x;
    const right = flip ? x : x + width;
    if (left < lastRight + 2) {
      compact.add(idx);
    } else {
      lastRight = right;
    }
  }
  return compact;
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
  readonly gestureId: string;
  moved: boolean;
}

export function SequenceStrip() {
  const studio = useStudio();
  const sequence = studio?.openSequence;

  const [addOpenAtMs, setAddOpenAtMs] = useState<number | null>(null);
  const [rulerWidth, setRulerWidth] = useState(600);
  const [scrubTimeMs, setScrubTimeMs] = useState(0);
  const [hoveredMarkerIdx, setHoveredMarkerIdx] = useState<number | null>(null);
  const [focusedMarkerIdx, setFocusedMarkerIdx] = useState<number | null>(null);
  const [draggingMarkerIdx, setDraggingMarkerIdx] = useState<number | null>(
    null,
  );

  const trackRef = useRef<HTMLDivElement | null>(null);
  const rulerRef = useRef<HTMLDivElement | null>(null);
  const playheadRef = useRef<HTMLDivElement | null>(null);
  const addButtonRef = useRef<HTMLButtonElement | null>(null);
  const addDialogRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<ActiveDrag | null>(null);
  const suppressNextClickRef = useRef(false);

  const seqLengthMs = sequence?.length ?? 5000;
  const compactMarkerIndices = useMemo(
    () =>
      computeCompactMarkerIndices(
        sequence?.markers ?? [],
        seqLengthMs,
        rulerWidth,
      ),
    [sequence?.markers, seqLengthMs, rulerWidth],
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

  // Close Add dialog on Escape.
  useEffect(() => {
    if (addOpenAtMs === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setAddOpenAtMs(null);
        addButtonRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [addOpenAtMs]);

  // Update playhead via CSS transform without React re-renders per frame.
  useEffect(() => {
    if (!studio || !sequence) return;
    let rafId = 0;
    const updatePlayhead = () => {
      const ph = playheadRef.current;
      const track = trackRef.current;
      if (ph && track) {
        const liveMs = studio.getSequenceTimeMs();
        const tMs = liveMs !== null ? liveMs : studio.sequenceTimeMsRef.current;
        if (tMs <= sequence.length) {
          studio.sequenceTimeMsRef.current = tMs;
          const x = (tMs / sequence.length) * track.clientWidth;
          ph.style.display = "";
          ph.style.transform = `translateX(${x.toFixed(2)}px)`;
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

  const cancelActiveDrag = useCallback(() => {
    const drag = dragRef.current;
    if (!drag || !studio) return;
    dragRef.current = null;
    if (drag.kind !== "scrub" && drag.moved) {
      studio.cancelGesture();
    }
  }, [studio]);

  // Escape cancels an active pointer drag and leaves no undo step.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && dragRef.current) {
        e.preventDefault();
        e.stopPropagation();
        cancelActiveDrag();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [cancelActiveDrag]);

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
    runGestureCommand,
    endGesture,
    seekSequence,
    getSequenceTimeMs,
    sequenceTimeMsRef,
  } = studio;

  const clipById = new Map<string, Clip>(
    (docState.motion?.clips ?? []).map((c) => [c.id, c]),
  );
  const itemNameByKey = new Map(analysis.items.map((it) => [it.key, it.name]));

  const currentLineMs = () => {
    const liveMs = getSequenceTimeMs();
    const t = liveMs !== null ? liveMs : sequenceTimeMsRef.current;
    return Math.max(0, Math.min(sequence.length, t));
  };

  const handleRulerPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const track = trackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(
      0,
      Math.min(1, (e.clientX - rect.left) / rect.width),
    );
    const timeMs = roundToSequenceStepMs(ratio * sequence.length);
    setScrubTimeMs(timeMs);
    seekSequence(timeMs);
    dragRef.current = {
      kind: "scrub",
      pointerId: e.pointerId,
      startX: e.clientX,
      startValueMs: timeMs,
      trackLeft: rect.left,
      trackWidth: rect.width,
      gestureId: "scrub",
      moved: true,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleBlockPointerDown = (
    e: ReactPointerEvent<HTMLButtonElement>,
    block: Sequence["blocks"][number],
  ) => {
    if (e.button !== 0) return;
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
      gestureId: `drag-blk-${block.id}`,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleGripPointerDown = (
    e: ReactPointerEvent<HTMLButtonElement>,
    block: Sequence["blocks"][number],
  ) => {
    if (e.button !== 0) return;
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
      gestureId: `drag-len-${block.id}`,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleMarkerPointerDown = (
    e: ReactPointerEvent<HTMLButtonElement>,
    markerIndex: number,
    atMs: number,
  ) => {
    if (e.button !== 0) return;
    const track = trackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    dragRef.current = {
      kind: "marker",
      markerIndex,
      pointerId: e.pointerId,
      startX: e.clientX,
      startValueMs: atMs,
      trackLeft: rect.left,
      trackWidth: rect.width,
      gestureId: `drag-mk-${markerIndex.toString()}`,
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
      setScrubTimeMs(timeMs);
      seekSequence(timeMs);
      return;
    }
    if (!drag.moved && Math.abs(e.clientX - drag.startX) <= 3) return;
    drag.moved = true;
    const deltaMs =
      drag.trackWidth > 0
        ? ((e.clientX - drag.startX) / drag.trackWidth) * sequence.length
        : 0;
    if (drag.kind === "block" && drag.blockId) {
      const rawStart = drag.startValueMs + deltaMs;
      const snapped = snapToMarkerMs(
        rawStart,
        sequence.markers,
        sequence.length,
        drag.trackWidth,
      );
      const clamped = clampBlockStartMs(snapped, sequence.length);
      selectBlock(drag.blockId);
      runGestureCommand(
        {
          kind: "move-sequence-block",
          clipId: sequence.id,
          blockId: drag.blockId,
          start: clamped,
        },
        drag.gestureId,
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
      const maxLen = Math.max(
        BLOCK_MIN_LENGTH_MS,
        sequence.length - drag.blockStartMs,
      );
      const nextLen = Math.max(
        BLOCK_MIN_LENGTH_MS,
        Math.min(maxLen, snappedEnd - drag.blockStartMs),
      );
      runGestureCommand(
        {
          kind: "resize-sequence-block",
          clipId: sequence.id,
          blockId: drag.blockId,
          length: nextLen,
        },
        drag.gestureId,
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
        drag.gestureId,
      );
    }
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    if (drag.kind !== "scrub" && drag.moved) {
      suppressNextClickRef.current = true;
      endGesture();
    }
  };

  const handlePointerCancel = (e: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    cancelActiveDrag();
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
    const nextStart = clampBlockStartMs(block.start + delta, sequence.length);
    selectBlock(block.id);
    runGestureCommand(
      {
        kind: "move-sequence-block",
        clipId: sequence.id,
        blockId: block.id,
        start: nextStart,
      },
      `key-blk-${block.id}`,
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
    const maxLen = Math.max(BLOCK_MIN_LENGTH_MS, sequence.length - block.start);
    const nextLen = Math.max(
      BLOCK_MIN_LENGTH_MS,
      Math.min(maxLen, block.length + delta),
    );
    runGestureCommand(
      {
        kind: "resize-sequence-block",
        clipId: sequence.id,
        blockId: block.id,
        length: nextLen,
      },
      `key-len-${block.id}`,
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
    const nextAt = Math.max(0, Math.min(sequence.length, atMs + delta));
    runGestureCommand(
      {
        kind: "move-sequence-marker",
        clipId: sequence.id,
        markerIndex,
        at: nextAt,
      },
      `key-mk-${markerIndex.toString()}`,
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
        <span className="sp" />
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
              type="range"
              className="sr-only seq-time-slider"
              aria-label="Time"
              min={0}
              max={sequence.length}
              step={SEQUENCE_STEP_MS}
              value={scrubTimeMs}
              onChange={(e) => {
                const nextMs = Number(e.target.value);
                setScrubTimeMs(nextMs);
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
              const meta = targetClip
                ? clipKindMeta(targetClip.kind)
                : { label: "Missing", icon: "warn" as const };
              const subjectLabel = !targetClip
                ? "The scene"
                : targetClip.kind === "movement"
                  ? (itemNameByKey.get(selectionKey(targetClip.target)) ??
                    targetClip.target.id)
                  : "The scene";
              const clipLabel = targetClip ? targetClip.name : "missing clip";
              const leftPct = (block.start / sequence.length) * 100;
              const visibleLen = Math.min(
                block.length,
                Math.max(
                  BLOCK_MIN_START_FROM_END_MS,
                  sequence.length - block.start,
                ),
              );
              const widthPct = (visibleLen / sequence.length) * 100;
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
                      className={targetClip ? "blk" : "blk blk-warn"}
                      aria-pressed={isSelected}
                      aria-label={`${subjectLabel}, ${clipLabel}, starts at ${(block.start / 1000).toFixed(2)} seconds. Arrow keys move it`}
                      style={{
                        left: `${leftPct.toFixed(4)}%`,
                        width: `${widthPct.toFixed(4)}%`,
                      }}
                      onPointerDown={(e) => {
                        handleBlockPointerDown(e, block);
                      }}
                      onPointerMove={handlePointerMove}
                      onPointerUp={handlePointerUp}
                      onPointerCancel={handlePointerCancel}
                      onKeyDown={(e) => {
                        handleBlockKeyDown(e, block);
                      }}
                      onKeyUp={endGesture}
                      onClick={() => {
                        if (suppressNextClickRef.current) {
                          suppressNextClickRef.current = false;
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
                        className="grip"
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
                          left: `${Math.min(
                            100,
                            ((block.start + visibleLen) / sequence.length) *
                              100,
                          ).toFixed(4)}%`,
                        }}
                        onPointerDown={(e) => {
                          handleGripPointerDown(e, block);
                        }}
                        onPointerMove={handlePointerMove}
                        onPointerUp={handlePointerUp}
                        onPointerCancel={handlePointerCancel}
                        onKeyDown={(e) => {
                          handleGripKeyDown(e, block);
                        }}
                        onKeyUp={endGesture}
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
            const flip = marker.at / sequence.length > 0.9;
            const isActive =
              hoveredMarkerIdx === idx ||
              focusedMarkerIdx === idx ||
              draggingMarkerIdx === idx;
            const isCompact = !isActive && compactMarkerIndices.has(idx);
            const classes = [
              "mark",
              flip ? "flip" : undefined,
              isCompact ? "compact" : undefined,
              isActive ? "active" : undefined,
            ]
              .filter(Boolean)
              .join(" ");
            return (
              <div
                key={`${idx.toString()}:${marker.name}`}
                className={classes}
                style={{ left: `${pct.toFixed(4)}%` }}
              >
                <button
                  type="button"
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
                  onBlur={() => {
                    setFocusedMarkerIdx((prev) => (prev === idx ? null : prev));
                  }}
                  onPointerDown={(e) => {
                    setDraggingMarkerIdx(idx);
                    handleMarkerPointerDown(e, idx, marker.at);
                  }}
                  onPointerMove={handlePointerMove}
                  onPointerUp={(e) => {
                    setDraggingMarkerIdx(null);
                    handlePointerUp(e);
                  }}
                  onPointerCancel={(e) => {
                    setDraggingMarkerIdx(null);
                    handlePointerCancel(e);
                  }}
                  onKeyDown={(e) => {
                    handleMarkerKeyDown(e, idx, marker.at);
                  }}
                  onKeyUp={endGesture}
                >
                  <span className="mk-lbl">{marker.name}</span>
                </button>
              </div>
            );
          })}
          <div ref={playheadRef} className="play" />
        </div>
      </div>

      {addOpenAtMs !== null ? (
        <div className="seq-add">
          <div
            className="addscr"
            onClick={() => {
              setAddOpenAtMs(null);
            }}
          />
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
                onClick={() => {
                  setAddOpenAtMs(null);
                  addButtonRef.current?.focus();
                }}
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
