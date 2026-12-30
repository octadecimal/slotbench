import {
  FRAMES_COUNT_MAX,
  FRAMES_COUNT_MIN,
  FRAMES_SIZE_MAX,
  FRAMES_SIZE_MIN,
  FRAMES_SIZE_STEP,
  FRAMES_SPEED_MAX,
  FRAMES_SPEED_MIN,
  framesClipUsers,
  framesFpsForLength,
  framesPhoneMemoryBytes,
  framesSizeSliderMax,
  framesTimingForSpeed,
} from "@slotbench/animatica-document";
import type { Frames } from "@slotbench/motion";
import { Button, IconButton } from "@slotbench/ui/button";
import { useEffect, useRef, useState } from "react";
import { StudioIcon } from "../../icons.tsx";
import { useStudio } from "../../studio-context.tsx";
import { formatClipRowKb, formatKb } from "./format-sizes.ts";
import { useSliderGesture } from "./use-slider-gesture.ts";

function formatPhoneMemory(bytes: number): string {
  const kb = bytes / 1000;
  if (kb < 95) return `${Math.round(kb).toString()} KB`;
  return `${(kb / 1000).toFixed(1)} MB`;
}

export function FramesPanel({ clip }: { readonly clip: Frames }) {
  const studio = useStudio();
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const [dragCount, setDragCount] = useState<number | null>(null);
  const [dragSize, setDragSize] = useState<number | null>(null);
  const [rebuildError, setRebuildError] = useState<string | null>(null);

  const dragCountRef = useRef<number | null>(null);
  dragCountRef.current = dragCount;
  const dragSizeRef = useRef<number | null>(null);
  dragSizeRef.current = dragSize;

  const record = studio?.docState.framesRecords[clip.sheet];
  const hasRecord = record !== undefined;
  const realCount = clip.count;
  const realSize = record?.size ?? FRAMES_SIZE_MIN;
  const pending = studio?.docState.pendingRebuilds.find(
    (p) => p.sheetId === clip.sheet,
  );
  const effectiveCount = pending?.targetCount ?? realCount;
  const effectiveSize = pending?.targetSize ?? realSize;
  const maxSize = record
    ? framesSizeSliderMax(record.source.maxVisibleSide)
    : FRAMES_SIZE_MAX;

  const commitRebuild = (nextCount: number, nextSize: number) => {
    if (!studio || !hasRecord) return;
    setDragCount(null);
    setDragSize(null);
    setRebuildError(null);
    void studio
      .rebuildFrames(clip.id, { count: nextCount, size: nextSize })
      .then((res) => {
        if (!res.ok) {
          setRebuildError(res.message);
        }
      });
  };

  const { sliderHandlers, applySliderChange, applySliderCommand } =
    useSliderGesture("frames", clip.id, studio, {
      onGestureEnd: (controlId, committed) => {
        if (controlId !== "count" && controlId !== "px") return;
        if (!committed) {
          setDragCount(null);
          setDragSize(null);
          return;
        }
        const nextCount = dragCountRef.current ?? effectiveCount;
        const nextSize = dragSizeRef.current ?? effectiveSize;
        commitRebuild(nextCount, nextSize);
      },
    });

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
    setDragCount(null);
    setDragSize(null);
    setRebuildError(null);
  }, [clip.id]);

  if (!studio) return null;

  const {
    docState,
    closeFrames,
    openEffect,
    openFrames,
    openSequenceView,
    clipReturnTarget,
    returnFromClipToSequence,
  } = studio;

  const picFile = docState.pictureFiles[clip.sheet];
  const sheetBytes = picFile?.bytes;
  const sizeBadge =
    sheetBytes === undefined ? "not known" : formatClipRowKb(sheetBytes).text;

  const displayCount = dragCount ?? effectiveCount;
  const displaySize = dragSize ?? effectiveSize;
  // Rule 2: `length` is the only stored truth about time; `fps` is always count * 1000 / length.
  // The 6..30 range limits only the Speed slider thumb, which stands at its end.
  const exactRealFps = framesFpsForLength(displayCount, clip.length);
  const displayFpsReadout = Math.max(1, Math.round(exactRealFps));
  const sliderFpsValue = Math.max(
    FRAMES_SPEED_MIN,
    Math.min(FRAMES_SPEED_MAX, displayFpsReadout),
  );

  const phoneMemoryText =
    picFile?.width !== undefined && picFile.height !== undefined
      ? formatPhoneMemory(framesPhoneMemoryBytes(picFile.width, picFile.height))
      : "not known";

  const users = framesClipUsers(docState.motion, clip);
  const noRecordReason =
    "No source picture is saved for this clip, so Pictures and Size can’t be changed. Speed still works.";

  const handleCountChange = (nextVal: number, el: HTMLInputElement) => {
    if (!hasRecord) return;
    const clamped = Math.max(
      FRAMES_COUNT_MIN,
      Math.min(FRAMES_COUNT_MAX, Math.round(nextVal)),
    );
    applySliderChange(
      "count",
      (owner) => {
        if (owner !== undefined) {
          setDragCount(clamped);
        } else {
          commitRebuild(clamped, effectiveSize);
        }
      },
      el,
      displayCount.toString(),
    );
  };

  const handleSizeChange = (nextVal: number, el: HTMLInputElement) => {
    if (!hasRecord) return;
    const clamped = Math.max(
      FRAMES_SIZE_MIN,
      Math.min(
        maxSize,
        Math.round(nextVal / FRAMES_SIZE_STEP) * FRAMES_SIZE_STEP,
      ),
    );
    applySliderChange(
      "px",
      (owner) => {
        if (owner !== undefined) {
          setDragSize(clamped);
        } else {
          commitRebuild(effectiveCount, clamped);
        }
      },
      el,
      displaySize.toString(),
    );
  };

  const handleSpeedChange = (nextVal: number, el: HTMLInputElement) => {
    // Rule 2: Speed sets length from the number of pictures the panel shows (including pending count).
    const shownTiming = framesTimingForSpeed({ count: displayCount }, nextVal);
    applySliderCommand(
      "fps",
      {
        kind: "update-frames-clip",
        clipId: clip.id,
        fps: framesFpsForLength(clip.count, shownTiming.length),
        length: shownTiming.length,
      },
      el,
      sliderFpsValue.toString(),
    );
  };

  return (
    <>
      <div className="panel-head">
        <div className="panel-title">
          {clipReturnTarget ? (
            <Button
              type="button"
              size="small"
              variant="secondary"
              className="panel-back-seq"
              onClick={returnFromClipToSequence}
            >
              <StudioIcon name="back" />
              Back to {clipReturnTarget.sequenceName}
            </Button>
          ) : (
            <IconButton
              type="button"
              size="small"
              className="panel-back"
              label="Back"
              onClick={closeFrames}
            >
              <StudioIcon name="back" />
            </IconButton>
          )}
          <h2 ref={headingRef} tabIndex={-1}>
            {clip.name}
          </h2>
          <span className="spacer" />
          <span
            className="chip"
            title="What this clip adds to the game's download"
          >
            {sizeBadge}
          </span>
        </div>
        <p className="panel-sub">
          The scene · Frames. A few pictures shown one after another.
        </p>
      </div>

      <div className="panel-body frames-panel">
        <section className="panel-sec ctl">
          <div className="panel-sec-h">
            <h3>Pictures</h3>
          </div>

          <div className="f">
            <label htmlFor="s-count">Pictures</label>
            <input
              type="range"
              id="s-count"
              min={FRAMES_COUNT_MIN}
              max={FRAMES_COUNT_MAX}
              step={1}
              value={displayCount}
              disabled={!hasRecord}
              title={!hasRecord ? noRecordReason : undefined}
              onChange={(e) => {
                handleCountChange(
                  Number(e.currentTarget.value),
                  e.currentTarget,
                );
              }}
              {...sliderHandlers("count", displayCount.toString())}
            />
            <output htmlFor="s-count" id="o-count">
              {displayCount.toString()}
            </output>
          </div>

          <div className="f">
            <label htmlFor="s-fps">Speed</label>
            <input
              type="range"
              id="s-fps"
              min={FRAMES_SPEED_MIN}
              max={FRAMES_SPEED_MAX}
              step={1}
              value={sliderFpsValue}
              aria-valuetext={`${displayFpsReadout.toString()} a second`}
              onChange={(e) => {
                handleSpeedChange(
                  Number(e.currentTarget.value),
                  e.currentTarget,
                );
              }}
              {...sliderHandlers("fps", sliderFpsValue.toString())}
            />
            <output htmlFor="s-fps" id="o-fps">
              {displayFpsReadout.toString()} a second
            </output>
          </div>

          <div className="f">
            <label htmlFor="s-px">Size</label>
            <input
              type="range"
              id="s-px"
              min={FRAMES_SIZE_MIN}
              max={maxSize}
              step={FRAMES_SIZE_STEP}
              value={displaySize}
              disabled={!hasRecord}
              title={!hasRecord ? noRecordReason : undefined}
              onChange={(e) => {
                handleSizeChange(
                  Number(e.currentTarget.value),
                  e.currentTarget,
                );
              }}
              {...sliderHandlers("px", displaySize.toString())}
            />
            <output htmlFor="s-px" id="o-px">
              {displaySize.toString()} px
            </output>
          </div>

          {!hasRecord ? (
            <p className="note" style={{ marginTop: "6px" }}>
              {noRecordReason}
            </p>
          ) : null}

          {rebuildError ? (
            <p className="note warnn" role="alert" style={{ marginTop: "6px" }}>
              {rebuildError}
            </p>
          ) : null}

          <p className="note" style={{ marginTop: "6px" }}>
            {sheetBytes !== undefined
              ? `${formatKb(sheetBytes / Math.max(1, realCount))} for each picture. `
              : ""}
            Frames clips cost the most, so keep them short and small.
          </p>

          <div className="kv" style={{ marginTop: "6px" }}>
            <span>In a phone’s memory</span>
            <b>{phoneMemoryText}</b>
          </div>
        </section>

        <section className="panel-sec">
          <div className="panel-sec-h">
            <h3>Used by</h3>
          </div>
          {users.length > 0 ? (
            <>
              <div className="clips">
                {users.map((u) => (
                  <button
                    key={u.clipId}
                    type="button"
                    className="clip"
                    onClick={() => {
                      if (u.kind === "effect") {
                        openEffect(u.clipId);
                      } else if (u.kind === "frames") {
                        openFrames(u.clipId);
                      } else {
                        openSequenceView(u.clipId);
                      }
                    }}
                  >
                    <span className="pic" aria-hidden="true">
                      <StudioIcon name={u.kind} className="ic" />
                    </span>
                    <span className="tx">
                      <b>{u.name}</b>
                      <small>
                        On the scene. That clip says where it appears
                      </small>
                    </span>
                  </button>
                ))}
              </div>
              {users.length > 1 ? (
                <p className="note" style={{ marginTop: "6px" }}>
                  A change here shows in{" "}
                  {users.length === 2
                    ? "both"
                    : `all ${users.length.toString()}`}
                  . The pictures are sent once.
                </p>
              ) : null}
            </>
          ) : (
            <p className="note">
              No other clip yet. A game can start it by its name.
            </p>
          )}
        </section>
      </div>
    </>
  );
}
