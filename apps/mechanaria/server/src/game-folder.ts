import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { readGameFolder } from "mechanaria-game-folder";
import {
  buildCheckPlan,
  type CheckPlan,
  type RecordedRound,
} from "mechanaria-engine-core/wire";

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
  const plan = buildCheckPlan(rounds.keys());
  const checkRounds = new Map<string, RecordedRound>();
  for (const { round } of plan.moments) {
    if (!checkRounds.has(round)) {
      checkRounds.set(round, recordedRound(rounds, round));
    }
  }
  if (plan.moments.length === 0 || checkRounds.size === 0) {
    throw new Error("This game has no recorded rounds for --check.");
  }
  return { plan, rounds: checkRounds };
}
