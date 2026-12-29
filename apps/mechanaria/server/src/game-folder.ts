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

/** Cycles through the check's recorded rounds in order, resetting on each new run. */
export function rehearseCheck({
  math,
  rounds,
}: Awaited<ReturnType<typeof openServerGame>>) {
  const firstSpin = rounds.has("loss")
    ? "loss"
    : [...rounds.keys()][0];
  const bigWin = ["big-win", "win", "line-win"].find((name) =>
    rounds.has(name),
  );
  const special = rounds.has("feature") ? "feature" : undefined;
  const order = [firstSpin, bigWin, special, firstSpin].filter(
    (name): name is string => name !== undefined,
  );
  const picks = order.map((name) => recordedRound(rounds, name));
  let cursor = 0;
  return {
    math: {
      ...math,
      pick() {
        const round = picks[cursor % picks.length]!;
        cursor++;
        return round;
      },
    },
    reset() {
      cursor = 0;
    },
  };
}
