/**
 * What the shared interface shows of a round's result. The celebration check reads it
 * too, for a scene that has no display of its own for the amount.
 */
import type { ModelReader, Running } from "mechanaria-engine-core/contract";
import { formatMoney } from "mechanaria-engine-core/money";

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

/** An amount in whole hundredths, in the session's currency and language. */
export const pageMoney =
  (model: Pick<ModelReader, "read">) => (hundredths: number) =>
    formatMoney(String(hundredths), {
      currency: model.read("session.currency") as string,
      language: model.read("session.language") as string,
    });

export type Word = "Win" | "Returned";

/** The word for what a round that is over has paid. */
export const resultWord = ({ amount, aboveBet }: Payout): Word =>
  amount > 0 && !aboveBet ? "Returned" : "Win";

/**
 * The amount that the counter shows now, and the word beside it. An amount up to the
 * round's bet is never called a win where it stands still: in a round that pays in
 * several steps, "Win" waits for an amount above the bet, or for the count that goes there.
 *
 * What stood when a round was over stays, as it was, while the reels of the next one roll.
 */
export function createPageResult(
  model: Pick<ModelReader, "read">,
  targets: Readonly<
    Record<
      string,
      {
        readonly offer: { readonly reads: object };
        readonly running: Pick<Running, "read">;
      }
    >
  >,
) {
  const counter = Object.values(targets).find(({ offer }) =>
    Object.hasOwn(offer.reads, "shownAmount"),
  )?.running;
  if (!counter) throw new Error("The game has no counter.");
  const reels = Object.values(targets).filter(({ offer }) =>
    Object.hasOwn(offer.reads, "landsIn"),
  );
  let word: Word | undefined;
  let cursor = 0;
  /** What stood when the last round was over. */
  let stood: { readonly shownWin: number; readonly word: Word } | undefined;
  /** It, while the next round has nothing to put in its place. */
  let held: typeof stood;
  let rolled = false;
  /** Whether a round has come since it was held. */
  let came = false;
  return () => {
    const leaving = counter.read("isLeaving") === true;
    const lifecycle = model.read("lifecycle");
    const idle = lifecycle === "idle";
    // An amount that still leaves in the next round is the last one's, never a new one.
    const shownWin = leaving && !idle ? 0 : Number(counter.read("shownAmount"));
    const counting = counter.read("isCounting") === true;
    const settled: Payout = {
      amount: Number(model.read("settled.win")),
      aboveBet: model.read("settled.aboveBet") === true,
    };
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

    if (idle) {
      // A spin that was refused or given up brought no round: the last one still stands.
      // A session that starts forgets its payout, and with that it goes.
      if (!held || came || shownWin > 0 || settled.amount === 0) {
        held = undefined;
        stood = shownWin > 0 ? { shownWin, word: said } : undefined;
      } else {
        stood = held;
      }
    } else if (stood) {
      held = stood;
      stood = undefined;
      rolled = false;
      came = false;
    }
    if (held && !idle) {
      came ||= lifecycle === "presenting";
      const rolling = reels.some(
        ({ running }) => Number(running.read("landsIn")) >= 0,
      );
      rolled ||= rolling;
      // Once the last reel has landed, a new amount takes its place, or nothing does.
      if (rolled && !rolling && (settled.amount === 0 || shownWin > 0)) {
        held = undefined;
      }
    }
    return held
      ? { ...held, counting: false, settled }
      : { shownWin, word: said, counting, settled };
  };
}
