import type { Problem } from "mechanaria-engine-core/contract";
import { engineFields } from "mechanaria-engine-core/engine";
import {
  gameCheck,
  gameCheckErrors,
  type GameCheck,
} from "mechanaria-engine-core/game-check";
import { assets } from "mechanaria-engine-core/systems/frontend/assets";
import { audio } from "mechanaria-engine-core/systems/frontend/audio";
import { clock } from "mechanaria-engine-core/systems/clock";
import { input } from "mechanaria-engine-core/systems/frontend/input";
import { network } from "mechanaria-engine-core/systems/frontend/network";
import { stage } from "mechanaria-engine-core/systems/frontend/stage";
import { scenesOf, type GameFiles } from "./game-parts.ts";
import { registry } from "./registry.ts";
import { soundErrors } from "./sound-check.ts";

const frontendWorld = {
  libraries: registry,
  systems: [stage, assets, audio, input, network, clock].map(
    ({ descriptor }) => descriptor,
  ),
  engineFields,
};

function revisionErrors(
  game: GameFiles["game"],
  scenes: ReturnType<typeof scenesOf>,
): Problem[] {
  const revisions = new Map(
    Object.entries(scenes).map(([id, { revision }]) => [id, revision]),
  );
  // A scene that the page does not have is an error of the check already.
  return Object.entries(game.scenes)
    .filter(
      ([id, { revision }]) => (revisions.get(id) ?? revision) !== revision,
    )
    .map(([id, { revision }]) => ({
      rule: "schema" as const,
      at: `scenes/${id}/revision`,
      message: `The game is made for revision ${revision}, and this is ${revisions.get(id)}.`,
    }));
}

/** Checks only blocking errors before running a game on the page (omits editor/clip warnings). */
export function checkFrontendErrors({
  game,
  facts,
  scene,
}: Pick<GameFiles, "game" | "facts" | "scene">): readonly Problem[] {
  const scenes = scenesOf({ scene });
  return [
    ...gameCheckErrors({
      game,
      side: "frontend",
      world: frontendWorld,
      math: facts,
      scenes,
    }),
    ...revisionErrors(game, scenes),
  ];
}

/** Says what is wrong with the frontend of a game, before anything of it runs. */
export function checkFrontend({
  game,
  facts,
  scene,
  manifest,
}: Pick<GameFiles, "game" | "facts" | "scene"> &
  Partial<Pick<GameFiles, "manifest">>): GameCheck {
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
