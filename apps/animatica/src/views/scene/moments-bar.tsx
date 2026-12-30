import {
  PREVIEW_MOMENTS,
  type PreviewMoment,
} from "@slotbench/animatica-document";
import { IconButton } from "@slotbench/ui/button";
import { Segmented } from "@slotbench/ui/segmented";
import { StudioIcon } from "../../icons.tsx";
import { useStudio } from "../../studio-context.tsx";

type BarMomentValue = PreviewMoment | "clip";

const MOMENT_LABELS: Record<PreviewMoment, string> = {
  idle: "Idle",
  spin: "Spin",
  land: "Land",
  win: "Win",
  "big win": "Big win",
};

export function MomentsBar() {
  const studio = useStudio();
  if (!studio) return null;

  const {
    analysis,
    canPlay,
    playing,
    togglePlaying,
    activeClipId,
    openEffectId,
    openMovementId,
    openFramesId,
    hasCandidatePreview,
    openSequence,
    activeMoment,
    momentDone,
    startMoment,
    stopMoment,
  } = studio;
  const isPlaying = canPlay && playing && !momentDone;
  const inClip =
    openEffectId !== null ||
    openMovementId !== null ||
    openFramesId !== null ||
    hasCandidatePreview ||
    openSequence !== undefined ||
    activeClipId !== null;
  const currentValue: BarMomentValue =
    activeMoment ?? (inClip ? "clip" : "idle");

  const options = [
    ...(inClip
      ? [
          {
            value: "clip" as const,
            label: "This clip",
          },
        ]
      : []),
    ...PREVIEW_MOMENTS.map((moment) => {
      const needsReels = moment === "spin" || moment === "land";
      const disabled = needsReels && !analysis.hasReels;
      return {
        value: moment,
        label: (
          <>
            {moment !== "idle" ? (
              <StudioIcon name="play" className="frame-icon ic" />
            ) : null}
            <span>{MOMENT_LABELS[moment]}</span>
          </>
        ),
        disabled,
        ...(disabled
          ? { attributes: { title: "This scene has no reels" } }
          : {}),
      };
    }),
  ];

  const handleMomentClick = (next: BarMomentValue) => {
    if (next === "clip") {
      stopMoment();
      return;
    }
    startMoment(next);
  };

  return (
    <>
      <IconButton
        type="button"
        variant="secondary"
        label={isPlaying ? "Pause everything" : "Play everything"}
        title={isPlaying ? "Pause" : "Play"}
        disabled={!canPlay}
        onClick={togglePlaying}
      >
        <StudioIcon name={isPlaying ? "pause" : "play"} />
      </IconButton>
      <span className="eyebrow">Preview a moment</span>
      <Segmented<BarMomentValue>
        className="moments-seg"
        ariaLabel="Game moments"
        value={currentValue}
        onChange={handleMomentClick}
        options={options}
      />
      <p className="mnote">
        Only a preview. Mechanaria decides when clips play.
      </p>
    </>
  );
}
