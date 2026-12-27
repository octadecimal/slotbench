import type { Game } from "mechanaria-engine-core/document";
import type { SampleRound } from "mechanaria-studio-editing/rounds";
import type { PagePreview } from "mechanaria-studio-preview";

/** Hands-on controls for the preview page's optional sound demo. */
export function trySound(
  preview: PagePreview,
  game: Game,
  round: SampleRound,
  gameWith: (bet: string) => Game,
) {
  const controls = document.getElementById("sound-demo");
  const files = document.querySelector<HTMLSelectElement>("#sound-files");
  if (!controls || !files) throw new Error("The sound demo has no controls.");
  let changes = 0;
  const actions: Record<string, () => void> = {
    "play-round": () => preview.play(),
    "pause-round": () => preview.pause(),
    "jump-round": () => preview.jumpTo(0),
    "tune-round": () => preview.show(gameWith(`Bet ${++changes}`)),
    "play-sound": () => preview.sounds.play(files.value),
    "stop-sound": () => preview.sounds.stop(),
  };
  for (const [id, action] of Object.entries(actions)) {
    document.getElementById(id)?.addEventListener("click", action);
  }
  const unsubscribe = preview.subscribe(() => {
    if (preview.read().picture !== "current") return;
    unsubscribe();
    for (const [id, { title }] of Object.entries(game.sounds)) {
      const seconds = preview.sounds.seconds(id);
      const option = new Option(
        seconds === undefined
          ? `${title} (no file)`
          : `${title} (${seconds.toFixed(2)} s)`,
        id,
      );
      option.disabled = seconds === undefined;
      files.add(option);
    }
  });
  controls.hidden = false;
  preview.show(game);
  preview.showRound(round);
}
