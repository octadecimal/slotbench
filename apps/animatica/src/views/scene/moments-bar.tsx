import { IconButton } from "@slotbench/ui/button";
import { StudioIcon } from "../../icons.tsx";
import { useStudio } from "../../studio-context.tsx";

export function MomentsBar() {
  const studio = useStudio();
  if (!studio) return null;

  const { analysis, playing, togglePlaying } = studio;
  const canPlay = analysis.hasAnyPlayableIdle;
  const isPlaying = canPlay && playing;

  return (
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
  );
}
