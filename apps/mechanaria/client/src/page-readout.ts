/**
 * What the shared interface shows of a round's result. The celebration check reads it
 * too, for a scene that has no display of its own for the amount.
 */
import type { ModelReader, Running } from "mechanaria-engine-core/contract";

export interface Payout {
  readonly amount: number;
  /** Whether the total up to this step, with the step's own wins, is above the bet. */
  readonly aboveBet: boolean;
}

/** Everything a game's orchestrations reach, among it the counter. */
export type Targets = Readonly<
  Record<
    string,
    { readonly offer: { readonly reads: object }; readonly running: Running }
  >
>;

const currency = new Intl.NumberFormat("en-US", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

export const money = (hundredths: number) => currency.format(hundredths / 100);

export type Word = "Win" | "Returned";

/** The word for what a round that is over has paid. */
export const resultWord = ({ amount, aboveBet }: Payout): Word =>
  amount > 0 && !aboveBet ? "Returned" : "Win";

/** The word and the amount that stand in the interface's place for the win. */
export const resultText = (shownWin: number, word: Word) => ({
  word,
  amount: money(shownWin),
});

/**
 * The amount that the counter shows now, and the word beside it. An amount up to the
 * round's bet is never called a win where it stands still: in a round that pays in
 * several steps, "Win" waits for an amount above the bet, or for the count that goes there.
 */
export function createPageResult(
  model: Pick<ModelReader, "read">,
  targets: Targets,
) {
  const counter = Object.values(targets).find(({ offer }) =>
    Object.hasOwn(offer.reads, "shownAmount"),
  )?.running;
  if (!counter) throw new Error("The game has no counter.");
  let word: Word | undefined;
  let cursor = 0;
  return () => {
    const shownWin = Number(counter.read("shownAmount"));
    const counting = counter.read("isCounting") === true;
    const settled: Payout = {
      amount: Number(model.read("settled.win")),
      aboveBet: model.read("settled.aboveBet") === true,
    };
    const leaving = counter.read("isLeaving") === true;
    // A jump back starts over: the word of a later step says nothing of this one. The
    // next round also puts the place back, while the amount of the last one leaves.
    const before = cursor;
    cursor = Number(model.read("round.cursor"));
    if (shownWin === 0 || (cursor < before && !leaving)) word = undefined;
    // The word stays that of the amount, also while it leaves for the next round.
    if (shownWin > 0 && !leaving) {
      if (shownWin > Number(model.read("settled.bet"))) word = "Win";
      else if (!settled.aboveBet) word = "Returned";
      // The total is above the bet and the amount not yet. A word that stands stays.
      else word ??= counting ? "Win" : "Returned";
    }
    // No amount stands without a word, and one that was never read as it stood is not
    // called a win.
    const said: Word = shownWin === 0 ? "Win" : (word ??= "Returned");
    return { shownWin, word: said, counting, settled };
  };
}
