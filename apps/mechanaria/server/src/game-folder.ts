import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readGameFolder } from "mechanaria-game-folder";
import type { CheckPlan, RecordedRound } from "mechanaria-engine-core/wire";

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
  const firstSpin = rounds.has("loss") ? "loss" : [...rounds.keys()][0];
  const moments: { readonly name: string; readonly round: string }[] = [];
  const omitted: { readonly name: string; readonly reason: string }[] = [];

  if (firstSpin !== undefined) {
    moments.push({ name: "spin", round: firstSpin });
  }
  omitted.push({
    name: "tension",
    reason: "game has no reel tension yet",
  });

  if (rounds.has("big-win")) {
    moments.push({ name: "big-win", round: "big-win" });
  } else if (rounds.has("largest-win")) {
    omitted.push({
      name: "big-win",
      reason: "the largest win of this game is medium",
    });
    moments.push({ name: "largest-win", round: "largest-win" });
  } else {
    const fallbackWin = ["win", "line-win"].find((name) => rounds.has(name));
    omitted.push({
      name: "big-win",
      reason: "game has no big-win recorded round",
    });
    if (fallbackWin !== undefined) {
      moments.push({ name: fallbackWin, round: fallbackWin });
    }
  }

  if (rounds.has("feature")) {
    moments.push({ name: "special-win", round: "feature" });
  } else {
    omitted.push({
      name: "special-win",
      reason: "game has no special win",
    });
  }

  if (firstSpin !== undefined) {
    moments.push({ name: "next-spin", round: firstSpin });
  }

  const picks = moments.map(({ round }) => recordedRound(rounds, round));
  if (picks.length === 0) {
    throw new Error("This game has no recorded rounds for --check.");
  }
  const plan: CheckPlan = { moments, omitted };
  let cursor = 0;
  return {
    plan,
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
