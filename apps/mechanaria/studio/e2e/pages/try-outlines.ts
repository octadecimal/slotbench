import type { Game } from "mechanaria-engine-core/document";
import type { Mark, Preview } from "mechanaria-studio-editing/preview";
import type { SampleRound } from "mechanaria-studio-editing/rounds";

/** Hands-on controls for the preview page's optional outlines demo. */
export function tryOutlines(
  preview: Preview,
  game: Game,
  round: SampleRound,
  gameWith: (bet: string) => Game,
) {
  const controls = document.getElementById("outlines-demo");
  const picked = document.getElementById("picked");
  if (!controls || !picked)
    throw new Error("The outlines demo has no controls.");
  const scene = "pocket-table";
  const marks: Mark[] = [
    {
      element: { scene, element: "reel-area" },
      look: "root",
      label: "Reel area",
    },
    {
      element: { scene, element: "spin-face" },
      look: "chosen",
      label: "Spin face",
    },
    {
      element: { scene, element: "bet-minus" },
      look: "part",
      label: "Bet minus",
    },
  ];
  preview.mark(marks);
  preview.onElement((did, element) => {
    if (did !== "press") return;
    picked.textContent = element ? `Selected ${element.element}` : "No element";
    preview.mark(element ? [...marks, { element, look: "selected" }] : marks);
  });
  let changes = 0;
  document
    .getElementById("play")
    ?.addEventListener("click", () => preview.play());
  document
    .getElementById("restart")
    ?.addEventListener("click", () => preview.jumpTo(0));
  document.getElementById("rebuild")?.addEventListener("click", () => {
    changes += 1;
    preview.show(gameWith(`Bet ${changes}`));
  });
  controls.hidden = false;
  preview.show(game);
  preview.showRound(round);
}
