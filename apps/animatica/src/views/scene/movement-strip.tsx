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
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useStudio } from "../../studio-context.tsx";
import { buildMotionTrace } from "./movement-trace.ts";
import { useSliderGesture } from "./use-slider-gesture.ts";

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

function formatMovementSec(ms: number): string {
  const roundedTenths = Math.round(ms / 100) * 100;
  if (Math.abs(ms - roundedTenths) < 0.5) {
    return (roundedTenths / 1000).toFixed(1);
  }
  return Number((ms / 1000).toFixed(3)).toString();
}

function sameTraceFields(
  a: Movement | undefined,
  b: Movement | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.id === b.id &&
    a.length === b.length &&
    a.hold === b.hold &&
    a.strength === b.strength &&
    a.easing === b.easing &&
    a.whole === b.whole &&
    a.bones === b.bones &&
    a.pictures === b.pictures
  );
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
  const { beginPointerDrag, keyControlHandlers } = useSliderGesture(
    "movement",
    movement?.id ?? "",
    studio,
  );

  const trackRef = useRef<HTMLDivElement | null>(null);
  const playheadRef = useRef<HTMLDivElement | null>(null);
  const [trackWidthPx, setTrackWidthPx] = useState(0);

  // Show the clip before the last finished step or Redo; nothing directly after
  // opening the clip or directly after Undo (no permanent lower bound on depth).
  const undoTrackRef = useRef<{
    clipId: string | null;
    lastUndoDepth: number;
    showDashed: boolean;
  }>({
    clipId: null,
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
      lastUndoDepth: undoDepth,
      showDashed: false,
    };
  } else if (undoDepth !== undoTrackRef.current.lastUndoDepth) {
    undoTrackRef.current.showDashed =
      undoDepth > undoTrackRef.current.lastUndoDepth;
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

  // Throttle active clip snapshot to at most once per animation frame during a drag
  // so both the motion line and its time scale come from the same moment.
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

  const displayClip =
    renderedClip && movement && renderedClip.id === movement.id
      ? renderedClip
      : movement;

  const traceClipRef = useRef<Movement | undefined>(displayClip);
  if (!sameTraceFields(displayClip, traceClipRef.current)) {
    traceClipRef.current = displayClip;
  }
  const traceSourceClip = traceClipRef.current;

  const prevSourceRef = useRef<Movement | undefined>(prevClip);
  if (!sameTraceFields(prevClip, prevSourceRef.current)) {
    prevSourceRef.current = prevClip;
  }
  const prevSourceClip = prevSourceRef.current;

  const activeFullTimeMs = traceSourceClip
    ? traceSourceClip.length + traceSourceClip.hold
    : 0;
  const prevFullTimeMs = prevSourceClip
    ? prevSourceClip.length + prevSourceClip.hold
    : 0;
  const displayDurationMs = Math.max(1, activeFullTimeMs, prevFullTimeMs);

  // Each trace is built once on its own timeline [0, fullTime] and scaled onto displayDurationMs in SVG.
  const trace = useMemo(
    () =>
      traceSourceClip
        ? buildMotionTrace(traceSourceClip, rig, activeFullTimeMs)
        : null,
    [activeFullTimeMs, rig, traceSourceClip],
  );

  const prevTrace = useMemo(
    () =>
      prevSourceClip
        ? buildMotionTrace(prevSourceClip, rig, prevFullTimeMs)
        : null,
    [prevFullTimeMs, prevSourceClip, rig],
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

  if (!studio || !movement || !trace) return null;

  const fullTimeMs = movement.length + movement.hold;
  const isLooping = movementLoops(movement);
  const loopStart = movement.loop?.start ?? 0;
  const loopEnd = movement.loop
    ? Math.min(movement.loop.end, fullTimeMs)
    : fullTimeMs;
  const visualLoopEnd = Math.min(loopEnd, activeFullTimeMs);
  const visualLoopStart = Math.min(loopStart, visualLoopEnd);

  const labelPlacement = isLooping
    ? computeLoopLabelPlacement(
        visualLoopStart,
        visualLoopEnd,
        displayDurationMs,
        trackWidthPx,
      )
    : null;

  const startHandleDrag = (
    handle: "a" | "b",
    e: ReactPointerEvent<HTMLElement>,
  ) => {
    const track = trackRef.current;
    const storedLoop = committedClip?.loop ?? movement.loop;
    if (!track || !isLooping || !storedLoop) return;
    const startX = e.clientX;
    const startTrackWidth = track.clientWidth;
    const startDisplayDurationMs = displayDurationMs;
    const startFullTimeMs = fullTimeMs;
    const storedStart = storedLoop.start;
    const storedEnd = storedLoop.end;
    const visualEnd = Math.min(storedEnd, startFullTimeMs);
    const startVisualMs = handle === "a" ? storedStart : visualEnd;
    const clipId = movement.id;

    beginPointerDrag(`loop-${handle}`, e, track, (moveEvent) => {
      const deltaMs =
        startTrackWidth > 0
          ? ((moveEvent.clientX - startX) / startTrackWidth) *
            startDisplayDurationMs
          : 0;
      const rawMs = startVisualMs + deltaMs;
      if (handle === "a") {
        const clamped = clampMovementLoopStartMs(rawMs, visualEnd);
        const atStart =
          clamped === clampMovementLoopStartMs(startVisualMs, visualEnd);
        return {
          kind: "set-movement-loop",
          clipId,
          loop: atStart
            ? { start: storedStart, end: storedEnd }
            : { start: clamped, end: visualEnd },
        };
      }
      const clamped = clampMovementLoopEndMs(
        rawMs,
        storedStart,
        startFullTimeMs,
      );
      const atStart =
        clamped ===
        clampMovementLoopEndMs(startVisualMs, storedStart, startFullTimeMs);
      return {
        kind: "set-movement-loop",
        clipId,
        loop: atStart
          ? { start: storedStart, end: storedEnd }
          : { start: storedStart, end: clamped },
      };
    });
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

  const loopKeyHandlers = (handle: "a" | "b") =>
    keyControlHandlers(`loop-${handle}`, (key) => {
      if (!isLooping) return null;
      const step =
        key === "PageUp" || key === "PageDown"
          ? MOVEMENT_LOOP_STEP_MS * 5
          : MOVEMENT_LOOP_STEP_MS;
      const curVal = handle === "a" ? loopStart : loopEnd;
      let nextVal = curVal;
      if (key === "ArrowLeft" || key === "ArrowDown" || key === "PageDown") {
        nextVal = curVal - step;
      } else if (
        key === "ArrowRight" ||
        key === "ArrowUp" ||
        key === "PageUp"
      ) {
        nextVal = curVal + step;
      } else if (key === "Home") {
        nextVal = 0;
      } else if (key === "End") {
        nextVal = fullTimeMs;
      }
      const storedLoop = committedClip?.loop;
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
      if (
        storedLoop &&
        nextLoop.start === storedLoop.start &&
        nextLoop.end === Math.min(storedLoop.end, fullTimeMs)
      ) {
        return {
          kind: "set-movement-loop",
          clipId: movement.id,
          loop: { start: storedLoop.start, end: storedLoop.end },
        };
      }
      return {
        kind: "set-movement-loop",
        clipId: movement.id,
        loop: nextLoop,
      };
    });

  const activeScaleX = activeFullTimeMs / displayDurationMs;
  const prevScaleX = prevFullTimeMs / displayDurationMs;

  const showPrevThin =
    prevTrace &&
    prevTrace.thinPoints &&
    (prevTrace.thinPoints !== trace.thinPoints || prevScaleX !== activeScaleX);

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
          {prevTrace ? (
            <g
              transform={
                prevScaleX < 1
                  ? `scale(${prevScaleX.toFixed(6)}, 1)`
                  : undefined
              }
            >
              {prevTrace.thickPoints ? (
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
            </g>
          ) : null}
          <g
            transform={
              activeScaleX < 1
                ? `scale(${activeScaleX.toFixed(6)}, 1)`
                : undefined
            }
          >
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
          </g>
        </svg>

        {displayClip && displayClip.hold > 0 ? (
          <div
            className="holdr"
            style={{
              left: `${((displayClip.length / displayDurationMs) * 100).toString()}%`,
              width: `${((displayClip.hold / displayDurationMs) * 100).toString()}%`,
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
                left: `${((visualLoopStart / displayDurationMs) * 100).toString()}%`,
                width: `${(((visualLoopEnd - visualLoopStart) / displayDurationMs) * 100).toString()}%`,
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
                left: `${((visualLoopStart / displayDurationMs) * 100).toString()}%`,
              }}
              {...loopKeyHandlers("a")}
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
                left: `${((visualLoopEnd / displayDurationMs) * 100).toString()}%`,
              }}
              {...loopKeyHandlers("b")}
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
