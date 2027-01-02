/**
 * The whole check of a made game's frontend, with its warnings. The page runs only a part
 * of it, so it is a file of its own, and no game's first download holds the rest.
 */
import { gameCheck, type GameCheck } from "mechanaria-engine-core/game-check";
import { frontendWorld, revisionErrors } from "./check-frontend.ts";
import { scenesOf } from "./game-parts.ts";
import { controlsErrors, type CheckedFiles } from "./page-controls-check.ts";
import { soundErrors } from "./sound-check.ts";

/** Says what is wrong with the frontend of a game, before anything of it runs. */
export function checkFrontend(files: CheckedFiles): GameCheck {
  const { game, facts, scene, manifest } = files;
  const scenes = scenesOf({ scene });
  const { errors, warnings } = gameCheck({
    game,
    side: "frontend",
    world: frontendWorld,
    math: facts,
    scenes,
  });
  return {
    warnings,
    errors: [
      ...errors,
      ...revisionErrors(game, scenes),
      ...controlsErrors(files, frontendWorld, scenes),
      // The sounds are looked for in a graph, which only a game without errors has.
      ...(errors.length
        ? []
        : soundErrors(
            { game, ...(manifest && { manifest }) },
            frontendWorld,
            scenes,
          )),
    ],
  };
}
