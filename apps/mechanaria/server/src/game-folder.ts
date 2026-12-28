import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readGameFolder } from "mechanaria-game-folder";
import type { RecordedRound } from "mechanaria-engine-core/wire";

export function openServerGame(
  folder = dirname(
    fileURLToPath(import.meta.resolve("mechanaria-pocket-lines/game.json")),
  ),
) {
  return readGameFolder(folder);
}

export function recordedRound(
  rounds: ReadonlyMap<string, RecordedRound>,
  name: string,
) {
  const round = rounds.get(name);
  if (round) return round;
  if (rounds.size === 0) throw new Error("This game has no recorded rounds.");
  throw new Error(
    `Unknown recorded round "${name}". Choose from ${[...rounds.keys()].join(", ")}.`,
  );
}

export function rehearse(
  { math, rounds }: Awaited<ReturnType<typeof openServerGame>>,
  names: string,
) {
  const picks = names.split(",").map((name) => recordedRound(rounds, name));
  return {
    ...math,
    pick() {
      const round = picks.shift();
      if (!round) throw new Error("There are no more recorded rounds to play.");
      return round;
    },
  };
}
