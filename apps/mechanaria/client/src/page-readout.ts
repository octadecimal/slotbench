/**
 * What the shared interface shows of a round's result. The celebration check reads it
 * too, for a scene that has no display of its own for the amount.
 */
import type { ModelReader, Running } from "mechanaria-engine-core/contract";

export interface Payout {
  readonly amount: number;
  readonly bet: number;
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

export const resultWord = ({ amount, bet }: Payout) =>
  amount > 0 && amount <= bet ? "Returned" : "Win";

/** The word and the amount that stand in the interface's place for the win. */
export const resultText = (shownWin: number, shown: Payout | undefined) => ({
  word: shown ? resultWord(shown) : "Win",
  amount: money(shownWin),
});

/** The amount that the counter shows now, and the round it is the result of. */
export function createPageResult(
  model: Pick<ModelReader, "read">,
  targets: Targets,
) {
  const counter = Object.values(targets).find(({ offer }) =>
    Object.hasOwn(offer.reads, "shownAmount"),
  )?.running;
  if (!counter) throw new Error("The game has no counter.");
  const amount = (field: string) => Number(model.read(field));
  let shown: Payout | undefined;
  return () => {
    const shownWin = Number(counter.read("shownAmount"));
    const settled: Payout = {
      amount: amount("settled.win"),
      bet: amount("shown.bet"),
    };
    // The words stay those of the amount, also while it leaves for the next round.
    if (shownWin === 0) shown = undefined;
    else if (counter.read("isLeaving") !== true) shown = settled;
    return { shownWin, shown, settled };
  };
}
