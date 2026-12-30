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
} from "@slotbench/animatica-document";
import type { Movement } from "@slotbench/motion";
import { Button, IconButton } from "@slotbench/ui/button";
import { useEffect, useRef } from "react";
import { StudioIcon } from "../../icons.tsx";
import { selectionKey } from "../../scene-model.ts";
import { useStudio } from "../../studio-context.tsx";
import { formatClipRowKb } from "./format-sizes.ts";
import { useSliderGesture } from "./use-slider-gesture.ts";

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
  const { sliderHandlers, applySliderCommand, isAtGestureStart } =
    useSliderGesture("movement", clip.id, studio);

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, [clip.id]);

  if (!studio) return null;

  const {
    docState,
    analysis,
    closeMovement,
    clipReturnTarget,
    returnFromClipToSequence,
    runCommand,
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
  const strengthPctLabel = Number((clip.strength * 100).toFixed(1)).toString();
  const clampedStrengthPct = Math.max(
    Math.round(MOVEMENT_STRENGTH_MIN * 100),
    Math.min(
      Math.round(MOVEMENT_STRENGTH_MAX * 100),
      Math.round(clip.strength * 100),
    ),
  );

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
          {subjectName} · Movement. {movementKindSentence(clip)}{" "}
          {clipStatus?.stillInLayout
            ? (clipStatus.stillReason ?? "Not visible in this layout.")
            : "Played live."}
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
                const rawVal = e.currentTarget.value;
                applySliderCommand(
                  "len",
                  {
                    kind: "set-movement-length",
                    clipId: clip.id,
                    length: isAtGestureStart("len", rawVal)
                      ? committedClip.length
                      : Number(rawVal),
                  },
                  e.currentTarget,
                  clip.length.toString(),
                );
              }}
              {...sliderHandlers("len", clip.length.toString())}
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
                const rawVal = e.currentTarget.value;
                applySliderCommand(
                  "strength",
                  {
                    kind: "set-movement-strength",
                    clipId: clip.id,
                    strength: isAtGestureStart("strength", rawVal)
                      ? committedClip.strength
                      : Number(rawVal) / 100,
                  },
                  e.currentTarget,
                  clampedStrengthPct.toString(),
                );
              }}
              {...sliderHandlers("strength", clampedStrengthPct.toString())}
            />
            <output htmlFor="s-strength">{strengthPctLabel}%</output>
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
                const rawVal = e.currentTarget.value;
                applySliderCommand(
                  "hold",
                  {
                    kind: "set-movement-hold",
                    clipId: clip.id,
                    hold: isAtGestureStart("hold", rawVal)
                      ? committedClip.hold
                      : Number(rawVal),
                  },
                  e.currentTarget,
                  clip.hold.toString(),
                );
              }}
              {...sliderHandlers("hold", clip.hold.toString())}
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
