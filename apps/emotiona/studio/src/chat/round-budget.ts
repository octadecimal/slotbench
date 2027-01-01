// Whether a game's features can finish inside the engine's limit on the steps
// of one round. A round that reaches the limit fails in play.

import type { LinesDraft } from "../model/lines-draft";
import {
  defaultDimensions,
  maxComposedSteps,
} from "../round-contract/composed";

/**
 * The engine steps one feature spin takes apart from its wins, counted in
 * `composed/engine.rs`: the spin counter, its start, a draw for each of the
 * five reels, the grid, the evaluation, the multiplier's two counters or a lock,
 * and a retrigger. The limit, `maxComposedSteps`, mirrors `MAX_STEPS_V8`.
 */
const spinSteps = 12;
/** How unlikely a round that runs out of steps must be. */
const negligible = 1e-9;
const cells = defaultDimensions.reels * defaultDimensions.rows;

/** The paylines a spin pays on average, with each stop equally likely. */
function winsPerSpin({ awards, lines, strips }: LinesDraft) {
  const least = new Map<string, number>();
  for (const { symbolId, count } of awards)
    least.set(symbolId, Math.min(count, least.get(symbolId) ?? count));
  let perLine = 0;
  for (const [symbolId, count] of least)
    perLine += strips
      .slice(0, count)
      .reduce(
        (chance, strip) =>
          chance *
          (strip.filter((id) => id === symbolId).length / strip.length),
        1,
      );
  return perLine * lines.length;
}

/**
 * The most steps a Hold & Spin takes. Each new hold starts its count again, and
 * every payline can win on a held grid.
 */
export function holdSteps({ lines }: LinesDraft, entry: number, spins: number) {
  return (cells - entry + 1) * spins * (spinSteps + lines.length) + 2 * cells;
}

/** The most free spins a round has room for, after everything else in it. */
export function freeSpinRoom(draft: LinesDraft) {
  const { holdSpin, lines } = draft;
  const base = spinSteps + lines.length;
  const held = holdSpin
    ? holdSteps(draft, holdSpin.entryThreshold, holdSpin.initialSpins)
    : 0;
  // Twice the average wins, because a few spins pay far more than most.
  const each = spinSteps + Math.ceil(2 * winsPerSpin(draft));
  return Math.floor((maxComposedSteps - base - held) / each);
}

/** The most spins Hold & Spin can start with and still finish. */
export function holdSpinRoom(draft: LinesDraft, entry: number) {
  const each = (cells - entry + 1) * (spinSteps + draft.lines.length);
  return Math.floor(
    (maxComposedSteps - (spinSteps + draft.lines.length) - 2 * cells) / each,
  );
}

/**
 * The chance that Free Spins take more than `room` spins in all. They start with
 * `initial`, and each spin adds `extra` more with chance `retrigger`. The
 * chance of exactly k retriggers is initial / n times the binomial chance of k
 * in n = initial + extra * k spins.
 */
export function overrun(
  initial: number,
  extra: number,
  retrigger: number,
  room: number,
) {
  if (initial > room) return 1;
  if (retrigger <= 0) return 0;
  if (retrigger >= 1) return 1;
  const logs = [0];
  for (let n = 1; n <= room; n++) logs.push((logs[n - 1] ?? 0) + Math.log(n));
  let within = 0;
  for (let k = 0; initial + extra * k <= room; k++) {
    const n = initial + extra * k;
    within +=
      (initial / n) *
      Math.exp(
        (logs[n] ?? 0) -
          (logs[k] ?? 0) -
          (logs[n - k] ?? 0) +
          k * Math.log(retrigger) +
          (n - k) * Math.log1p(-retrigger),
      );
  }
  return Math.max(0, 1 - within);
}

/** Why a round could not finish these features, in words for the person. */
export function tooLong(
  draft: LinesDraft,
  retrigger: number,
): string | undefined {
  const { freeSpins, holdSpin } = draft;
  if (holdSpin) {
    const most = holdSpinRoom(draft, holdSpin.entryThreshold);
    if (holdSpin.initialSpins > most)
      return `Hold & Spin with ${holdSpin.initialSpins} spins could run longer than a round allows. Ask for ${most} spins or fewer, or fewer paylines.`;
  }
  // A symbol conversion never runs longer than sixteen spins.
  if (
    freeSpins &&
    !freeSpins.conversion &&
    overrun(
      freeSpins.initialSpins,
      freeSpins.retriggerSpins,
      retrigger,
      freeSpinRoom(draft),
    ) > negligible
  )
    return "These Free Spins could run longer than a round allows. Ask for fewer free spins or extra spins, or a higher retrigger.";
}
