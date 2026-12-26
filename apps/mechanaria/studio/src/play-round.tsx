import { Button } from "@slotbench/ui/button";
import type { Studio } from "mechanaria-studio-editing/studio";
import { Icon } from "mechanaria-studio-parts/icon";
import { useReadable } from "mechanaria-studio-parts/use-readable";
import { useEffect, useId } from "react";

/** Plays the round in the preview. It is off while the game has errors, and says why. */
export function PlayRound({ studio }: { readonly studio: Studio }) {
  const {
    reading: { errors },
  } = useReadable(studio.document);
  const { playing, picture } = useReadable(studio.preview);
  const reasonId = useId();
  const broken = errors.length > 0;
  const off = !playing && (broken || picture === "none");
  const reason = !off
    ? undefined
    : broken
      ? `Fix ${errors.length === 1 ? "the error" : `the ${errors.length} errors`} first. Play is off while the game has errors.`
      : "There is no picture to play yet.";

  useEffect(() => {
    if (broken && playing) studio.preview.pause();
  }, [broken, playing, studio]);

  return (
    <>
      {/* Not `disabled`, so that the keyboard reaches it and hears why it is off. */}
      <Button
        type="button"
        variant="primary"
        className="studio-play"
        aria-disabled={off || undefined}
        aria-describedby={reason && reasonId}
        title={reason}
        onClick={() => {
          if (off) return;
          // In the press itself, which is what lets the browser start sound.
          if (playing) studio.preview.pause();
          else studio.preview.play();
        }}
      >
        <Icon name={playing ? "pause" : "play"} />{" "}
        {playing ? "Pause" : "Play round"}
      </Button>
      {reason && (
        <span id={reasonId} className="ui-sr-only">
          {reason}
        </span>
      )}
    </>
  );
}
