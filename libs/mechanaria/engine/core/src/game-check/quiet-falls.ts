import type { Problem } from "../contract/index.ts";
import {
  faceOfGroup,
  groupOf,
  own,
  settingBehind,
  type Game,
  type World,
} from "../document/index.ts";
import {
  resolveGraph,
  type Place,
  type ResolvedGroup,
  type ResolvedModule,
} from "../graph/index.ts";
import type { RecordedRound } from "../wire/index.ts";

type Rounds = Iterable<Pick<RecordedRound, "events">>;
type Link = Extract<Game["frontend"]["children"][string], { library: string }>;

/**
 * A falling round marks its winners in each step, so that a player sees what leaves. With
 * `amount` no cell is marked, so a game of such math must show boxes. Reels that open
 * change the grid too, and only the operation tells the two apart.
 *
 * It needs the recorded rounds, so it holds where they are at hand. The player's page has
 * none. The world needs the highlight and every group that holds one.
 */
export function quietFallProblems(
  game: Game,
  world: World,
  rounds: Rounds,
): Problem[] {
  if (!falls(rounds)) return [];
  const { top } = resolveGraph(game, "frontend", world, {});
  return amountPlaces(game.frontend, top, world).map((at) => ({
    rule: "schema",
    at,
    message:
      'wins.quiet "amount" is only for games without falls, and symbols fall in this game\'s math. Choose "box".',
  }));
}

function falls(rounds: Rounds): boolean {
  for (const { events } of rounds) {
    const falling = events.some(
      ({ payload }) =>
        payload.kind === "grid-transformed" && payload.operation === "cascade",
    );
    if (falling) return true;
  }
  return false;
}

/** Where the game's author can change each highlight that shows only the amount. */
function amountPlaces(
  written: Game["frontend"],
  resolved: ResolvedGroup,
  world: World,
): string[] {
  return Object.entries(resolved.children).flatMap(([name, node]) => {
    const child = own(written.children, name);
    if (!child) return [];
    if ("group" in child) {
      return "group" in node ? amountPlaces(child.group, node, world) : [];
    }
    return modulesIn(node)
      .filter(
        ({ library, settings }) =>
          library.descriptor.name === "mechanaria-win-highlight-frontend" &&
          settings["quiet"] === "amount",
      )
      .map(({ place }) =>
        place.inside
          ? onLink(child, place, world)
          : `${place.at}/settings/quiet`,
      );
  });
}

function modulesIn(node: ResolvedModule | ResolvedGroup): ResolvedModule[] {
  return "library" in node
    ? [node]
    : Object.values(node.children).flatMap(modulesIn);
}

/**
 * The name under which a link to a group sets the highlight's `quiet`, or can. A group
 * that sets it inside and shows no name for it leaves only the link.
 */
function onLink(link: Link, { at, inside }: Place, world: World): string {
  const group = groupOf(link, world);
  const shown = group ? Object.keys(faceOfGroup(group, world).settings) : [];
  const name = [...Object.keys(link.settings), ...shown].find(
    (one) => settingBehind(group, one, world) === `${inside ?? ""}quiet`,
  );
  return name === undefined ? at : `${at}/settings/${name}`;
}
