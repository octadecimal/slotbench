import type { Problem } from "mechanaria-engine-core/contract";
import { pageFeatures, type Game } from "mechanaria-engine-core/document";
import { engineFields } from "mechanaria-engine-core/engine";
import {
  gameCheck,
  gameCheckErrors,
  type GameCheck,
} from "mechanaria-engine-core/game-check";
import { resolveGraph, type ResolvedGroup } from "mechanaria-engine-core/graph";
import { hasTwoDecimals } from "mechanaria-engine-core/money";
import { assets } from "mechanaria-engine-core/systems/frontend/assets";
import { audio } from "mechanaria-engine-core/systems/frontend/audio";
import { clock } from "mechanaria-engine-core/systems/clock";
import { input } from "mechanaria-engine-core/systems/frontend/input";
import { network } from "mechanaria-engine-core/systems/frontend/network";
import { stage } from "mechanaria-engine-core/systems/frontend/stage";
import { scenesOf, type GameFiles } from "./game-parts.ts";
import { registry } from "./registry.ts";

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

type CheckedFiles = Pick<GameFiles, "game" | "facts" | "scene" | "page">;
type Backend = NonNullable<Game["backend"]>;

/** Every currency that the game's backend is set to. */
function* currencies(
  group: Backend,
  path: string,
): Generator<readonly [at: string, currency: string]> {
  for (const [name, child] of Object.entries(group.children)) {
    const at = `${path}/children/${name}`;
    if ("group" in child) {
      yield* currencies(child.group, `${at}/group`);
      continue;
    }
    for (const [setting, value] of Object.entries(child.settings)) {
      if (/(^|\.)currency$/.test(setting) && typeof value === "string") {
        yield [`${at}/settings/${setting}`, value];
      }
    }
  }
}

/**
 * What keeps the page's shared interface off a game: its own buttons or displays, no
 * counter to read the win from, and money that does not count in hundredths.
 */
function controlsErrors({ game, scene, page }: CheckedFiles): Problem[] {
  if (!pageFeatures(page).controls) return [];
  const problem = (at: string, message: string): Problem => ({
    rule: "schema",
    at,
    message: `The page has "controls", ${message}`,
  });
  const errors: Problem[] = [];
  let hasCounter = false;
  const walk = (group: ResolvedGroup, path: string) => {
    for (const [name, child] of Object.entries(group.children)) {
      const called = path ? `${path}.${name}` : name;
      if ("group" in child) {
        walk(child, called);
        continue;
      }
      const { library, references, place } = child;
      const kind = library.descriptor.name;
      const isCounter = kind === "mechanaria-counter-frontend";
      hasCounter ||= isCounter;
      const shows = isCounter
        ? references["value"] || references["root"]
        : (kind === "mechanaria-button-frontend" ||
            kind === "mechanaria-label-frontend") &&
          references["root"];
      if (shows) {
        errors.push(
          problem(
            place.at,
            `so the game cannot have its own button or display "${called}". Take its elements away.`,
          ),
        );
      }
    }
  };
  walk(
    resolveGraph(game, "frontend", frontendWorld, scenesOf({ scene })).top,
    "",
  );
  if (!hasCounter) {
    errors.push(
      problem("frontend", "which reads the win from a counter. Add one."),
    );
  }
  if (game.backend) {
    for (const [at, currency] of currencies(game.backend, "backend")) {
      if (hasTwoDecimals(currency)) continue;
      errors.push(
        problem(
          at,
          `which counts money in hundredths, and ${currency} does not.`,
        ),
      );
    }
  }
  return errors;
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
export function checkFrontend(files: CheckedFiles): GameCheck {
  const { game, facts, scene } = files;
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
      ...controlsErrors(files),
    ],
  };
}
