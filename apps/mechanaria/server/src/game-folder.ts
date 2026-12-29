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

/** Indivisible check rehearsal: plan and recorded rounds by name bundled together. */
export interface CheckRehearsal {
  readonly plan: CheckPlan;
  readonly rounds: ReadonlyMap<string, RecordedRound>;
}

/** Builds the check's recorded rounds keyed by name (the server keeps no cursor). */
export function rehearseCheck({
  rounds,
}: Awaited<ReturnType<typeof openServerGame>>): CheckRehearsal {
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

  const checkRounds = new Map<string, RecordedRound>();
  for (const { round } of moments) {
    if (!checkRounds.has(round)) {
      checkRounds.set(round, recordedRound(rounds, round));
    }
  }
  if (moments.length === 0 || checkRounds.size === 0) {
    throw new Error("This game has no recorded rounds for --check.");
  }
  const plan: CheckPlan = { moments, omitted };
  return { plan, rounds: checkRounds };
}
