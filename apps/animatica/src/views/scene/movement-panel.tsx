import {
  MOVEMENT_HOLD_STEP_MS,
  MOVEMENT_LENGTH_STEP_MS,
  MOVEMENT_LOOP_MIN_GAP_MS,
  MOVEMENT_STRENGTH_MAX,
  MOVEMENT_STRENGTH_MIN,
  MOVEMENT_STRENGTH_STEP,
  defaultMovementLoop,
  movementHoldSliderRange,
  movementKindSentence,
  movementLengthSliderRange,
  movementLoops,
  type DocumentCommand,
} from "@slotbench/animatica-document";
import type { Movement } from "@slotbench/motion";
import { Button, IconButton } from "@slotbench/ui/button";
import {
  useEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { StudioIcon } from "../../icons.tsx";
import { selectionKey } from "../../scene-model.ts";
import { useStudio } from "../../studio-context.tsx";
import { formatClipRowKb } from "./format-sizes.ts";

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

const FEEL_OPTIONS: readonly (readonly [Movement["easing"], string])[] = [
  ["even", "Even"],
  ["soft", "Soft"],
  ["snappy", "Snappy"],
  ["bouncy", "Bouncy"],
];

function formatMovementSec(ms: number): string {
  const roundedTenths = Math.round(ms / 100) * 100;
  if (Math.abs(ms - roundedTenths) < 0.5) {
    return (roundedTenths / 1000).toFixed(1);
  }
  return Number((ms / 1000).toFixed(3)).toString();
}

export function MovementPanel({ clip }: { readonly clip: Movement }) {
  const studio = useStudio();
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const sliderGestureRef = useRef<{
    readonly owner: string;
    readonly sliderId: string;
    readonly mode: "pointer" | "key";
    readonly pointerId?: number;
    readonly key?: string;
  } | null>(null);

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, [clip.id]);

  // Escape leaves the movement panel when no text input, select, or active gesture handles it.
  useEffect(() => {
    if (!studio) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (studio.hasActiveGesture()) return;
      const target = event.target;
      if (
        target instanceof HTMLInputElement &&
        target.type !== "range" &&
        target.type !== "button"
      ) {
        return;
      }
      if (
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement
      ) {
        return;
      }
      event.preventDefault();
      if (studio.clipReturnTarget) {
        studio.returnFromClipToSequence();
      } else {
        studio.closeMovement();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [studio]);

  // End or cancel any active slider gesture globally so releasing outside the input always settles.
  useEffect(() => {
    if (!studio) return;
    const onPointerUp = (e: PointerEvent) => {
      const g = sliderGestureRef.current;
      if (!g || g.mode !== "pointer" || g.pointerId !== e.pointerId) return;
      sliderGestureRef.current = null;
      studio.endGesture(g.owner);
    };
    const onPointerCancel = (e: PointerEvent) => {
      const g = sliderGestureRef.current;
      if (!g || g.mode !== "pointer" || g.pointerId !== e.pointerId) return;
      sliderGestureRef.current = null;
      studio.cancelGesture(g.owner);
    };
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("pointercancel", onPointerCancel, true);
    return () => {
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", onPointerCancel, true);
    };
  }, [studio]);

  if (!studio) return null;

  const {
    docState,
    analysis,
    closeMovement,
    clipReturnTarget,
    returnFromClipToSequence,
    runCommand,
    beginGesture,
    hasActiveGesture,
    runGestureCommand,
    endGesture,
    pictureErrors,
  } = studio;

  const { sizes, committedMotion } = docState;
  const committedClipRaw = committedMotion?.clips.find(
    (c) => c.id === clip.id && c.kind === "movement",
  );
  const committedClip =
    committedClipRaw?.kind === "movement" ? committedClipRaw : clip;

  const lengthRange = movementLengthSliderRange(committedClip);
  const holdRange = movementHoldSliderRange(committedClip);

  const item = analysis.itemByKey(selectionKey(clip.target));
  const subjectName = item?.name ?? clip.target.id;
  const clipStatus = item?.clips.find((c) => c.clip.id === clip.id);
  const firstProblem = clipStatus?.problems[0];
  const extraProblems = (clipStatus?.problems.length ?? 0) - 1;

  const sizeEntry = sizes.clips.find((c) => c.clipId === clip.id);
  const sizeBadge =
    !sizeEntry || sizeEntry.bytes === "not-known"
      ? "not known"
      : formatClipRowKb(sizeEntry.bytes).text;

  const fullTime = clip.length + clip.hold;
  const isLooping = movementLoops(clip);
  const strengthPct = Math.round(clip.strength * 100);
  const clampedStrengthPct = Math.max(
    Math.round(MOVEMENT_STRENGTH_MIN * 100),
    Math.min(Math.round(MOVEMENT_STRENGTH_MAX * 100), strengthPct),
  );

  const handleSliderPointerDown = (
    sliderId: string,
    e: ReactPointerEvent<HTMLInputElement>,
  ) => {
    if (e.button !== 0) return;
    if (hasActiveGesture()) {
      e.preventDefault();
      return;
    }
    const owner = `movement:${clip.id}:ptr:${sliderId}:${e.pointerId.toString()}`;
    if (beginGesture(owner)) {
      sliderGestureRef.current = {
        owner,
        sliderId,
        mode: "pointer",
        pointerId: e.pointerId,
      };
    }
  };

  const handleSliderPointerUp = (
    sliderId: string,
    e: ReactPointerEvent<HTMLInputElement>,
  ) => {
    const g = sliderGestureRef.current;
    if (
      g &&
      g.sliderId === sliderId &&
      g.mode === "pointer" &&
      g.pointerId === e.pointerId
    ) {
      sliderGestureRef.current = null;
      endGesture(g.owner);
    }
  };

  const handleSliderLostPointerCapture = (
    sliderId: string,
    e: ReactPointerEvent<HTMLInputElement>,
  ) => {
    const g = sliderGestureRef.current;
    if (
      g &&
      g.sliderId === sliderId &&
      g.mode === "pointer" &&
      g.pointerId === e.pointerId
    ) {
      sliderGestureRef.current = null;
      endGesture(g.owner);
    }
  };

  const handleSliderKeyDown = (
    sliderId: string,
    e: ReactKeyboardEvent<HTMLInputElement>,
  ) => {
    if (!SLIDER_KEYS.has(e.key) || e.repeat) return;
    const owner = `movement:${clip.id}:key:${sliderId}:${e.key}`;
    if (beginGesture(owner)) {
      sliderGestureRef.current = {
        owner,
        sliderId,
        mode: "key",
        key: e.key,
      };
    }
  };

  const handleSliderKeyUp = (
    sliderId: string,
    e: ReactKeyboardEvent<HTMLInputElement>,
  ) => {
    const g = sliderGestureRef.current;
    if (g && g.sliderId === sliderId && g.mode === "key" && g.key === e.key) {
      sliderGestureRef.current = null;
      endGesture(g.owner);
    }
  };

  const handleSliderBlur = (sliderId: string) => {
    const g = sliderGestureRef.current;
    if (g && g.sliderId === sliderId) {
      sliderGestureRef.current = null;
      endGesture(g.owner);
    }
  };

  const sliderHandlers = (sliderId: string) => ({
    onPointerDown: (e: ReactPointerEvent<HTMLInputElement>) => {
      handleSliderPointerDown(sliderId, e);
    },
    onPointerUp: (e: ReactPointerEvent<HTMLInputElement>) => {
      handleSliderPointerUp(sliderId, e);
    },
    onLostPointerCapture: (e: ReactPointerEvent<HTMLInputElement>) => {
      handleSliderLostPointerCapture(sliderId, e);
    },
    onKeyDown: (e: ReactKeyboardEvent<HTMLInputElement>) => {
      handleSliderKeyDown(sliderId, e);
    },
    onKeyUp: (e: ReactKeyboardEvent<HTMLInputElement>) => {
      handleSliderKeyUp(sliderId, e);
    },
    onBlur: () => {
      handleSliderBlur(sliderId);
    },
  });

  const applySliderCommand = (sliderId: string, command: DocumentCommand) => {
    const g = sliderGestureRef.current;
    if (g && g.sliderId === sliderId) {
      if (!hasActiveGesture()) return;
      runGestureCommand(command, g.owner);
    } else {
      runCommand(command);
    }
  };

  const toggleRepeat = () => {
    if (isLooping) {
      runCommand({
        kind: "set-movement-loop",
        clipId: clip.id,
        loop: undefined,
      });
    } else {
      const nextLoop = defaultMovementLoop(clip);
      if (!nextLoop) return;
      runCommand({
        kind: "set-movement-loop",
        clipId: clip.id,
        loop: nextLoop,
      });
    }
  };

  return (
    <div className="fx-panel mov-panel">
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
              onClick={closeMovement}
            >
              <StudioIcon name="back" />
            </IconButton>
          )}
          <h2 ref={headingRef} tabIndex={-1} title={clip.name}>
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
          {subjectName} · Movement. {movementKindSentence(clip)} Played live.
        </p>
      </div>

      <div className="panel-body">
        {clipStatus && !clipStatus.playable ? (
          <section className="panel-sec">
            <div className="warnbox">
              <strong>{clip.name}</strong> can’t be played.{" "}
              {firstProblem ? firstProblem.message : "This clip has a problem."}
              {extraProblems > 0
                ? ` (${extraProblems.toString()} more ${extraProblems === 1 ? "problem" : "problems"}.)`
                : ""}
            </div>
          </section>
        ) : null}

        {pictureErrors.length > 0 ? (
          <section className="panel-sec">
            <div className="warnbox">
              <strong>{pictureErrors[0]?.label}</strong> can’t be read.
              {pictureErrors.length > 1
                ? ` (${(pictureErrors.length - 1).toString()} more.)`
                : ""}{" "}
              {studio.canPlay
                ? "The rest of the scene plays."
                : "The scene is shown at rest."}
            </div>
          </section>
        ) : null}

        <section className="panel-sec ctl">
          <div className="panel-sec-h">
            <h3>Adjust</h3>
          </div>

          <div className="f">
            <label htmlFor="s-len">Length</label>
            <input
              type="range"
              id="s-len"
              min={lengthRange.min}
              max={lengthRange.max}
              step={MOVEMENT_LENGTH_STEP_MS}
              value={clip.length}
              onChange={(e) => {
                applySliderCommand("len", {
                  kind: "set-movement-length",
                  clipId: clip.id,
                  length: Number(e.currentTarget.value),
                });
              }}
              {...sliderHandlers("len")}
            />
            <output htmlFor="s-len">{formatMovementSec(clip.length)} s</output>
          </div>

          <div className="f">
            <label htmlFor="s-strength">Strength</label>
            <input
              type="range"
              id="s-strength"
              min={Math.round(MOVEMENT_STRENGTH_MIN * 100)}
              max={Math.round(MOVEMENT_STRENGTH_MAX * 100)}
              step={Math.round(MOVEMENT_STRENGTH_STEP * 100)}
              value={clampedStrengthPct}
              onChange={(e) => {
                applySliderCommand("strength", {
                  kind: "set-movement-strength",
                  clipId: clip.id,
                  strength: Number(e.currentTarget.value) / 100,
                });
              }}
              {...sliderHandlers("strength")}
            />
            <output htmlFor="s-strength">{strengthPct}%</output>
          </div>

          <div className="f">
            <span className="fl">Feel</span>
            <div className="seg" role="group" aria-label="Feel">
              {FEEL_OPTIONS.map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={clip.easing === value}
                  onClick={() => {
                    if (clip.easing === value) return;
                    runCommand({
                      kind: "set-movement-easing",
                      clipId: clip.id,
                      easing: value,
                    });
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="f">
            <label htmlFor="s-hold">Hold the end</label>
            <input
              type="range"
              id="s-hold"
              min={holdRange.min}
              max={holdRange.max}
              step={MOVEMENT_HOLD_STEP_MS}
              value={clip.hold}
              onChange={(e) => {
                applySliderCommand("hold", {
                  kind: "set-movement-hold",
                  clipId: clip.id,
                  hold: Number(e.currentTarget.value),
                });
              }}
              {...sliderHandlers("hold")}
            />
            <output htmlFor="s-hold">{formatMovementSec(clip.hold)} s</output>
          </div>

          <div className="f">
            <span className="fl" id="mov-lp">
              Repeat
            </span>
            <span className="note">
              {isLooping && clip.loop
                ? `${formatMovementSec(clip.loop.start)} to ${formatMovementSec(Math.min(clip.loop.end, fullTime))} s`
                : "Plays once"}
            </span>
            <button
              type="button"
              className="toggle"
              role="switch"
              aria-checked={isLooping}
              aria-labelledby="mov-lp"
              disabled={!isLooping && fullTime < MOVEMENT_LOOP_MIN_GAP_MS}
              onClick={toggleRepeat}
            />
          </div>
        </section>
      </div>
    </div>
  );
}
