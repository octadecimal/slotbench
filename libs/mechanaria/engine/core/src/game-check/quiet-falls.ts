import type { Problem } from "../contract/index.ts";
import type { Game } from "../document/index.ts";
import type { RecordedRound } from "../wire/index.ts";

/**
 * A falling round marks its winners in each step, so that a player sees what leaves. With
 * `amount` no cell is marked, so a game of such math must show boxes. Reels that open
 * change the grid too, and only the operation tells the two apart.
 *
 * It needs the recorded rounds, so it holds where they are at hand. The player's page has
 * none.
 */
export function quietFallProblems(
  game: Game,
  rounds: Iterable<Pick<RecordedRound, "events">>,
): Problem[] {
  const falls = [...rounds].some(({ events }) =>
    events.some(
      ({ payload }) =>
        payload.kind === "grid-transformed" && payload.operation === "cascade",
    ),
  );
  if (!falls) return [];
  return amountSettings(game.frontend, "frontend").map((at) => ({
    rule: "schema",
    at,
    message:
      'wins.quiet "amount" is only for games without falls, and symbols fall in this game\'s math. Choose "box".',
  }));
}

/** Where the game sets `amount`, on a module or on a group that shows the setting. */
function amountSettings(group: Game["frontend"], at: string): string[] {
  return Object.entries(group.children).flatMap(([name, child]) => {
    const here = `${at}/children/${name}`;
    if ("group" in child) {
      return amountSettings(child.group, `${here}/group`);
    }
    return Object.entries(child.settings).flatMap(([setting, value]) =>
      /(^|\.)quiet$/.test(setting) && value === "amount"
        ? [`${here}/settings/${setting}`]
        : [],
    );
  });
}
