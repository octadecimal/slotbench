import {
  MOVEMENT_LOOP_MIN_GAP_MS,
  MOVEMENT_LOOP_STEP_MS,
  clampMovementLoopEndMs,
  clampMovementLoopStartMs,
  movementLoops,
} from "@slotbench/animatica-document";
import type { Movement } from "@slotbench/motion";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useStudio } from "../../studio-context.tsx";
import { buildMotionTrace } from "./movement-trace.ts";

const HANDLE_HIT_RADIUS_PX = 24;
const LINE_CLEARANCE_PX = 8;
const LABEL_GAP_PX = 6;
const EDGE_PAD_PX = 4;

let loopLabelMeasureCtx: CanvasRenderingContext2D | null | undefined;
function measureLoopLabelPx(text: string): number {
  if (loopLabelMeasureCtx === undefined && typeof document !== "undefined") {
    loopLabelMeasureCtx = document.createElement("canvas").getContext("2d");
  }
  if (loopLabelMeasureCtx) {
    loopLabelMeasureCtx.font = "550 10px Inter, sans-serif";
    return Math.ceil(loopLabelMeasureCtx.measureText(text).width);
  }
  return Math.ceil(text.length * 5.6);
}

const HANDLE_KEYS = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

function formatMovementSec(ms: number): string {
  const roundedTenths = Math.round(ms / 100) * 100;
  if (Math.abs(ms - roundedTenths) < 0.5) {
    return (roundedTenths / 1000).toFixed(1);
  }
  return Number((ms / 1000).toFixed(3)).toString();
}

interface LabelPlacement {
  readonly fromLeftPx: number;
  readonly fromTopPx: number;
  readonly untilLeftPx: number;
  readonly untilTopPx: number;
}

export function computeLoopLabelPlacement(
  startMs: number,
  endMs: number,
  displayDurationMs: number,
  trackWidthPx: number,
): LabelPlacement {
  if (trackWidthPx <= 0 || displayDurationMs <= 0) {
    return {
      fromLeftPx: LINE_CLEARANCE_PX,
      fromTopPx: 2,
      untilLeftPx: LINE_CLEARANCE_PX,
      untilTopPx: 18,
    };
  }
  const aX = (startMs / displayDurationMs) * trackWidthPx;
  const bX = (endMs / displayDurationMs) * trackWidthPx;
  const fromW = measureLoopLabelPx("repeat from");
  const untilW = measureLoopLabelPx("until");

  // 1. Between the lines when both fit with 6 px between them and to the lines.
  if (
    bX - aX >=
    LINE_CLEARANCE_PX + fromW + LABEL_GAP_PX + untilW + LINE_CLEARANCE_PX
  ) {
    return {
      fromLeftPx: aX + LINE_CLEARANCE_PX,
      fromTopPx: 2,
      untilLeftPx: bX - LINE_CLEARANCE_PX - untilW,
      untilTopPx: 2,
    };
  }

  // 2. Otherwise "repeat from" left of start line and "until" right of end line.
  const fromFitsLeft = aX - LINE_CLEARANCE_PX - fromW >= EDGE_PAD_PX;
  const untilFitsRight =
    bX + LINE_CLEARANCE_PX + untilW <= trackWidthPx - EDGE_PAD_PX;

  if (fromFitsLeft && untilFitsRight) {
    return {
      fromLeftPx: aX - LINE_CLEARANCE_PX - fromW,
      fromTopPx: 2,
      untilLeftPx: bX + LINE_CLEARANCE_PX,
      untilTopPx: 2,
    };
  }

  // 3. Where one finds no room there, both stand on the side that has room,
  //    with "until" below "repeat from" (top: 18px), clear of both lines.
  if (!fromFitsLeft) {
    return {
      fromLeftPx: Math.min(
        bX + LINE_CLEARANCE_PX,
        Math.max(EDGE_PAD_PX, trackWidthPx - EDGE_PAD_PX - fromW),
      ),
      fromTopPx: 2,
      untilLeftPx: Math.min(
        bX + LINE_CLEARANCE_PX,
        Math.max(EDGE_PAD_PX, trackWidthPx - EDGE_PAD_PX - untilW),
      ),
      untilTopPx: 18,
    };
  }

  return {
    fromLeftPx: Math.max(EDGE_PAD_PX, aX - LINE_CLEARANCE_PX - fromW),
    fromTopPx: 2,
    untilLeftPx: Math.max(EDGE_PAD_PX, aX - LINE_CLEARANCE_PX - untilW),
    untilTopPx: 18,
  };
}

interface ActiveLoopDrag {
  readonly handle: "a" | "b";
  readonly pointerId: number;
  readonly startX: number;
  readonly startValueMs: number;
  readonly trackWidth: number;
  readonly displayDurationMs: number;
  readonly owner: string;
}

export function MovementStrip() {
  const studio = useStudio();
  const openMovementId = studio?.openMovementId ?? null;
  const clip =
    openMovementId !== null
      ? studio?.docState.motion?.clips.find(
          (c) => c.id === openMovementId && c.kind === "movement",
        )
      : undefined;
  const movement = clip?.kind === "movement" ? clip : undefined;

  const trackRef = useRef<HTMLDivElement | null>(null);
  const playheadRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<ActiveLoopDrag | null>(null);
  const keyGestureRef = useRef<{
    readonly handle: "a" | "b";
    readonly owner: string;
    readonly key: string;
  } | null>(null);
  const cancelledKeyRef = useRef<string | null>(null);
  const [trackWidthPx, setTrackWidthPx] = useState(0);

  // Track Undo depth while this clip is open so the dashed line belongs to
  // the last finished step (removed on Undo, restored on Redo).
  const undoTrackRef = useRef<{
    clipId: string | null;
    minUndoDepth: number;
    lastUndoDepth: number;
    showDashed: boolean;
  }>({
    clipId: null,
    minUndoDepth: 0,
    lastUndoDepth: 0,
    showDashed: false,
  });

  const undoDepth = studio?.docState.undoDepth ?? 0;
  const committedRaw = studio?.docState.committedMotion?.clips.find(
    (c) => c.id === openMovementId && c.kind === "movement",
  );
  const committedClip =
    committedRaw?.kind === "movement" ? committedRaw : undefined;

  const previousRaw = studio?.docState.previousMotion?.clips.find(
    (c) => c.id === openMovementId && c.kind === "movement",
  );
  const previousClip =
    previousRaw?.kind === "movement" ? previousRaw : undefined;

  if (undoTrackRef.current.clipId !== openMovementId) {
    undoTrackRef.current = {
      clipId: openMovementId,
      minUndoDepth: undoDepth,
      lastUndoDepth: undoDepth,
      showDashed: false,
    };
  } else if (undoDepth !== undoTrackRef.current.lastUndoDepth) {
    undoTrackRef.current.showDashed =
      undoDepth > undoTrackRef.current.lastUndoDepth &&
      undoDepth > undoTrackRef.current.minUndoDepth;
    undoTrackRef.current.lastUndoDepth = undoDepth;
  }

  const isGestureActive = studio?.hasActiveGesture() ?? false;
  const prevClip: Movement | undefined = isGestureActive
    ? committedClip
    : undoTrackRef.current.showDashed
      ? previousClip
      : undefined;

  const rig = movement
    ? studio?.docState.motion?.rigs.find(
        (r) =>
          r.target.kind === movement.target.kind &&
          r.target.id === movement.target.id,
      )
    : undefined;

  const fullTimeMs = movement ? movement.length + movement.hold : 0;
  const prevFullTimeMs = prevClip ? prevClip.length + prevClip.hold : 0;
  const displayDurationMs = Math.max(1, fullTimeMs, prevFullTimeMs);

  // Throttle trace recomputation to at most once per animation frame during a drag.
  const [renderedClip, setRenderedClip] = useState<Movement | undefined>(
    movement,
  );
  const pendingClipRef = useRef<Movement | undefined>(movement);
  const rafTraceRef = useRef<number | null>(null);
  pendingClipRef.current = movement;

  useEffect(() => {
    if (!isGestureActive) {
      if (rafTraceRef.current !== null) {
        cancelAnimationFrame(rafTraceRef.current);
        rafTraceRef.current = null;
      }
      setRenderedClip(movement);
      return;
    }
    if (rafTraceRef.current !== null) return;
    rafTraceRef.current = requestAnimationFrame(() => {
      rafTraceRef.current = null;
      setRenderedClip(pendingClipRef.current);
    });
  }, [isGestureActive, movement]);

  useEffect(() => {
    return () => {
      if (rafTraceRef.current !== null) {
        cancelAnimationFrame(rafTraceRef.current);
        rafTraceRef.current = null;
      }
    };
  }, []);

  const activeTraceClip = renderedClip ?? movement;
  const traceClipRef = useRef<Movement | undefined>(activeTraceClip);
  if (
    activeTraceClip === undefined ||
    traceClipRef.current === undefined ||
    activeTraceClip.id !== traceClipRef.current.id ||
    activeTraceClip.length !== traceClipRef.current.length ||
    activeTraceClip.hold !== traceClipRef.current.hold ||
    activeTraceClip.strength !== traceClipRef.current.strength ||
    activeTraceClip.easing !== traceClipRef.current.easing ||
    activeTraceClip.whole !== traceClipRef.current.whole ||
    activeTraceClip.bones !== traceClipRef.current.bones ||
    activeTraceClip.pictures !== traceClipRef.current.pictures
  ) {
    traceClipRef.current = activeTraceClip;
  }
  const traceSourceClip = traceClipRef.current;

  const trace = useMemo(
    () =>
      traceSourceClip
        ? buildMotionTrace(traceSourceClip, rig, displayDurationMs)
        : null,
    [traceSourceClip, displayDurationMs, rig],
  );

  const prevTrace = useMemo(
    () =>
      prevClip ? buildMotionTrace(prevClip, rig, displayDurationMs) : null,
    [displayDurationMs, prevClip, rig],
  );

  const trackWidthRef = useRef(0);
  const displayDurationRef = useRef(displayDurationMs);
  displayDurationRef.current = displayDurationMs;

  // Measure track width for non-overlapping loop labels and 24px hit-testing.
  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const update = () => {
      trackWidthRef.current = el.clientWidth;
      setTrackWidthPx(el.clientWidth);
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, [movement?.id]);

  // Animate playhead via transform without React work or layout reads per frame.
  const hasMovement = movement !== undefined;
  useEffect(() => {
    if (!studio || !hasMovement) return;
    let rafId = 0;
    const updatePlayhead = () => {
      const ph = playheadRef.current;
      const width = trackWidthRef.current;
      if (ph && width > 0) {
        const tMs = studio.getMovementTimeMs();
        if (tMs !== null) {
          const x = Math.min(
            width,
            Math.max(0, (tMs / displayDurationRef.current) * width),
          );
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
  }, [hasMovement, studio]);

  // Global pointer listeners for smooth loop handle dragging outside the track.
  useEffect(() => {
    if (!studio || !movement) return;
    const onPointerMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      if (!studio.hasActiveGesture()) {
        dragRef.current = null;
        return;
      }
      const deltaMs =
        drag.trackWidth > 0
          ? ((e.clientX - drag.startX) / drag.trackWidth) *
            drag.displayDurationMs
          : 0;
      const rawMs = drag.startValueMs + deltaMs;
      const curLoop = movement.loop;
      if (!curLoop) return;
      const curFull = movement.length + movement.hold;
      const curEnd = Math.min(curLoop.end, curFull);
      const nextLoop =
        drag.handle === "a"
          ? {
              start:
                clampMovementLoopStartMs(rawMs, curEnd) ===
                clampMovementLoopStartMs(drag.startValueMs, curEnd)
                  ? drag.startValueMs
                  : clampMovementLoopStartMs(rawMs, curEnd),
              end: curEnd,
            }
          : {
              start: curLoop.start,
              end:
                clampMovementLoopEndMs(rawMs, curLoop.start, curFull) ===
                clampMovementLoopEndMs(
                  drag.startValueMs,
                  curLoop.start,
                  curFull,
                )
                  ? drag.startValueMs
                  : clampMovementLoopEndMs(rawMs, curLoop.start, curFull),
            };
      studio.runGestureCommand(
        {
          kind: "set-movement-loop",
          clipId: movement.id,
          loop: nextLoop,
        },
        drag.owner,
      );
    };
    const onPointerUp = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      dragRef.current = null;
      if (!studio.hasActiveGesture()) return;
      studio.endGesture(drag.owner);
    };
    const onPointerCancel = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      dragRef.current = null;
      studio.cancelGesture(drag.owner);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const drag = dragRef.current;
      if (drag) {
        dragRef.current = null;
        studio.cancelGesture(drag.owner);
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const keyG = keyGestureRef.current;
      if (keyG) {
        cancelledKeyRef.current = keyG.key;
        keyGestureRef.current = null;
        studio.cancelGesture(keyG.owner);
        e.preventDefault();
        e.stopPropagation();
      }
    };
    const onWindowBlur = () => {
      const drag = dragRef.current;
      if (drag) {
        dragRef.current = null;
        studio.cancelGesture(drag.owner);
      }
      const keyG = keyGestureRef.current;
      if (keyG) {
        cancelledKeyRef.current = keyG.key;
        keyGestureRef.current = null;
        studio.cancelGesture(keyG.owner);
      }
    };
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("pointercancel", onPointerCancel, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", onWindowBlur);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", onPointerCancel, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", onWindowBlur);
    };
  }, [movement, studio]);

  if (!studio || !movement || !trace) return null;

  const isLooping = movementLoops(movement);
  const loopStart = movement.loop?.start ?? 0;
  const loopEnd = movement.loop
    ? Math.min(movement.loop.end, fullTimeMs)
    : fullTimeMs;

  const labelPlacement = isLooping
    ? computeLoopLabelPlacement(
        loopStart,
        loopEnd,
        displayDurationMs,
        trackWidthPx,
      )
    : null;

  const startHandleDrag = (
    handle: "a" | "b",
    e: ReactPointerEvent<HTMLElement>,
  ) => {
    const track = trackRef.current;
    if (!track || !isLooping) return;
    const owner = `movement-loop:${movement.id}:${handle}:${e.pointerId.toString()}`;
    if (!studio.beginGesture(owner)) return;
    e.preventDefault();
    dragRef.current = {
      handle,
      pointerId: e.pointerId,
      startX: e.clientX,
      startValueMs: handle === "a" ? loopStart : loopEnd,
      trackWidth: track.clientWidth,
      displayDurationMs,
      owner,
    };
  };

  const handleTrackPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !isLooping) return;
    const track = trackRef.current;
    if (!track) return;
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) return;
    const localX = e.clientX - rect.left;
    const aX = (loopStart / displayDurationMs) * rect.width;
    const bX = (loopEnd / displayDurationMs) * rect.width;
    const distA = Math.abs(localX - aX);
    const distB = Math.abs(localX - bX);
    if (distA <= HANDLE_HIT_RADIUS_PX || distB <= HANDLE_HIT_RADIUS_PX) {
      const tied = Math.abs(distA - distB) < 1e-6;
      const nearest: "a" | "b" = tied
        ? loopEnd >= fullTimeMs
          ? "a"
          : "b"
        : distA < distB
          ? "a"
          : "b";
      startHandleDrag(nearest, e);
    }
  };

  const handleSliderKeyDown = (
    handle: "a" | "b",
    e: ReactKeyboardEvent<HTMLButtonElement>,
  ) => {
    if (!HANDLE_KEYS.has(e.key) || !isLooping) return;
    e.preventDefault();
    if (e.repeat) {
      if (cancelledKeyRef.current === e.key) return;
      const g = keyGestureRef.current;
      if (!g || g.handle !== handle || g.key !== e.key) return;
      if (!studio.hasActiveGesture()) {
        cancelledKeyRef.current = e.key;
        keyGestureRef.current = null;
        return;
      }
    } else {
      if (cancelledKeyRef.current === e.key) {
        cancelledKeyRef.current = null;
      }
      const owner = `movement-loop-key:${movement.id}:${handle}:${e.key}`;
      if (!studio.beginGesture(owner)) return;
      keyGestureRef.current = { handle, owner, key: e.key };
    }
    const g = keyGestureRef.current;
    if (!g || g.handle !== handle) return;
    const activeOwner = g.owner;
    const step =
      e.key === "PageUp" || e.key === "PageDown"
        ? MOVEMENT_LOOP_STEP_MS * 5
        : MOVEMENT_LOOP_STEP_MS;
    const curVal = handle === "a" ? loopStart : loopEnd;
    let nextVal = curVal;
    if (
      e.key === "ArrowLeft" ||
      e.key === "ArrowDown" ||
      e.key === "PageDown"
    ) {
      nextVal = curVal - step;
    } else if (
      e.key === "ArrowRight" ||
      e.key === "ArrowUp" ||
      e.key === "PageUp"
    ) {
      nextVal = curVal + step;
    } else if (e.key === "Home") {
      nextVal = 0;
    } else if (e.key === "End") {
      nextVal = fullTimeMs;
    }
    const nextLoop =
      handle === "a"
        ? {
            start: clampMovementLoopStartMs(nextVal, loopEnd),
            end: loopEnd,
          }
        : {
            start: loopStart,
            end: clampMovementLoopEndMs(nextVal, loopStart, fullTimeMs),
          };
    studio.runGestureCommand(
      {
        kind: "set-movement-loop",
        clipId: movement.id,
        loop: nextLoop,
      },
      activeOwner,
    );
  };

  const handleSliderKeyUp = (
    handle: "a" | "b",
    e: ReactKeyboardEvent<HTMLButtonElement>,
  ) => {
    if (cancelledKeyRef.current === e.key) {
      cancelledKeyRef.current = null;
      return;
    }
    const g = keyGestureRef.current;
    if (g && g.handle === handle && g.key === e.key) {
      keyGestureRef.current = null;
      studio.endGesture(g.owner);
    }
  };

  const handleSliderBlur = (handle: "a" | "b") => {
    const g = keyGestureRef.current;
    if (g && g.handle === handle) {
      keyGestureRef.current = null;
      studio.endGesture(g.owner);
    }
  };

  const showPrevThin =
    prevTrace &&
    prevTrace.thinPoints &&
    prevTrace.thinPoints !== trace.thinPoints;

  return (
    <div className="mov-strip">
      <div className="sh">
        <b>{movement.name}</b>
        <span className="sh-time">{formatMovementSec(fullTimeMs)} s</span>
        <span className="opt">
          {trace.legend ? `· ${trace.legend}` : ""}
          {prevTrace ? " Dashed: before your last change" : ""}
        </span>
        <span className="spacer" />
        {isLooping ? (
          <span className="chip chip-own sh-repeat">
            Repeats {formatMovementSec(loopStart)} to{" "}
            {formatMovementSec(loopEnd)} s
          </span>
        ) : (
          <span className="sh-repeat">Plays once</span>
        )}
      </div>

      <div
        ref={trackRef}
        className="track"
        onPointerDown={handleTrackPointerDown}
      >
        <svg
          className="tr"
          viewBox="0 0 1000 78"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          {prevTrace && prevTrace.thickPoints ? (
            <polyline
              points={prevTrace.thickPoints}
              fill="none"
              style={{ stroke: "var(--color-locked)" }}
              strokeWidth="1.5"
              strokeDasharray="5 4"
              vectorEffect="non-scaling-stroke"
            />
          ) : null}
          {showPrevThin ? (
            <polyline
              points={prevTrace.thinPoints}
              fill="none"
              style={{ stroke: "var(--color-locked)" }}
              strokeWidth="1.2"
              strokeDasharray="3 3"
              vectorEffect="non-scaling-stroke"
            />
          ) : null}
          {trace.thinPoints ? (
            <polyline
              points={trace.thinPoints}
              fill="none"
              style={{ stroke: "var(--tint)" }}
              strokeWidth="1.2"
              vectorEffect="non-scaling-stroke"
            />
          ) : null}
          {trace.thickPoints ? (
            <polyline
              points={trace.thickPoints}
              fill="none"
              style={{ stroke: "var(--color-foreground)" }}
              strokeWidth="2"
              vectorEffect="non-scaling-stroke"
            />
          ) : null}
        </svg>

        {movement.hold > 0 ? (
          <div
            className="holdr"
            style={{
              left: `${((movement.length / displayDurationMs) * 100).toString()}%`,
              width: `${((movement.hold / displayDurationMs) * 100).toString()}%`,
            }}
          >
            held
          </div>
        ) : null}

        {isLooping ? (
          <>
            <div
              className="loopr"
              style={{
                left: `${((loopStart / displayDurationMs) * 100).toString()}%`,
                width: `${(((loopEnd - loopStart) / displayDurationMs) * 100).toString()}%`,
              }}
            />
            <button
              type="button"
              className="hd a"
              role="slider"
              aria-label="Repeat from"
              aria-valuemin={0}
              aria-valuemax={
                Math.max(0, loopEnd - MOVEMENT_LOOP_MIN_GAP_MS) / 1000
              }
              aria-valuenow={loopStart / 1000}
              aria-valuetext={`${formatMovementSec(loopStart)} seconds`}
              style={{
                left: `${((loopStart / displayDurationMs) * 100).toString()}%`,
              }}
              onKeyDown={(e) => {
                handleSliderKeyDown("a", e);
              }}
              onKeyUp={(e) => {
                handleSliderKeyUp("a", e);
              }}
              onBlur={() => {
                handleSliderBlur("a");
              }}
            />
            <button
              type="button"
              className="hd b"
              role="slider"
              aria-label="Repeat until"
              aria-valuemin={
                Math.min(fullTimeMs, loopStart + MOVEMENT_LOOP_MIN_GAP_MS) /
                1000
              }
              aria-valuemax={fullTimeMs / 1000}
              aria-valuenow={loopEnd / 1000}
              aria-valuetext={`${formatMovementSec(loopEnd)} seconds`}
              style={{
                left: `${((loopEnd / displayDurationMs) * 100).toString()}%`,
              }}
              onKeyDown={(e) => {
                handleSliderKeyDown("b", e);
              }}
              onKeyUp={(e) => {
                handleSliderKeyUp("b", e);
              }}
              onBlur={() => {
                handleSliderBlur("b");
              }}
            />
            {labelPlacement ? (
              <>
                <span
                  className="loop-lbl loop-lbl-from"
                  aria-hidden="true"
                  style={{
                    left: `${labelPlacement.fromLeftPx.toString()}px`,
                    top: `${labelPlacement.fromTopPx.toString()}px`,
                  }}
                >
                  repeat from
                </span>
                <span
                  className="loop-lbl loop-lbl-until"
                  aria-hidden="true"
                  style={{
                    left: `${labelPlacement.untilLeftPx.toString()}px`,
                    top: `${labelPlacement.untilTopPx.toString()}px`,
                  }}
                >
                  until
                </span>
              </>
            ) : null}
          </>
        ) : null}

        <div ref={playheadRef} className="play" />
      </div>
    </div>
  );
}
