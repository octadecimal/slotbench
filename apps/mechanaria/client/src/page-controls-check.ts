/**
 * The shared interface's rule for a game. The check of a made game runs it, and so does
 * the page of a game with a `page.json`, which is the only one that can ask for it.
 */
import type { Problem } from "mechanaria-engine-core/contract";
import type { Game } from "mechanaria-engine-core/document";
import { resolveGraph, type ResolvedGroup } from "mechanaria-engine-core/graph";
import { hasTwoDecimals } from "mechanaria-engine-core/money";
import type { GameFiles } from "./game-parts.ts";

export type CheckedFiles = Pick<
  GameFiles,
  "game" | "facts" | "scene" | "page"
> &
  Partial<Pick<GameFiles, "manifest">>;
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

/** The shortest from one bet to the next in a game with the shared interface. */
export const ROUND_MS = 2500;

/**
 * What keeps the page's shared interface off a game: its own buttons or displays, no
 * counter to read the win from, and money that does not count in hundredths.
 */
export function controlsErrors(
  { game, page }: CheckedFiles,
  world: Parameters<typeof resolveGraph>[2],
  scenes: Parameters<typeof resolveGraph>[3],
): Problem[] {
  if (!page?.controls) return [];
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
      const { library, references, settings, place } = child;
      const kind = library.descriptor.name;
      const isCounter = kind === "mechanaria-counter-frontend";
      hasCounter ||= isCounter;
      // A label without a format shows its word alone, which is a sign and not a display.
      const shows = isCounter
        ? references["value"] || references["root"]
        : kind === "mechanaria-button-frontend"
          ? references["root"] || references["face"]
          : kind === "mechanaria-label-frontend" &&
            settings["format"] !== "none" &&
            (references["root"] || references["value"] || references["word"]);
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
  walk(resolveGraph(game, "frontend", world, scenes).top, "");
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
