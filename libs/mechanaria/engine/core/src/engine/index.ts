import { mustPass, type Fields } from "../contract/index.ts";
import { eventsInMinorUnits, toMinorUnits } from "../wire/money.ts";
import type { RecordedEvent, RecordedRound } from "../wire/round.ts";

/** Where the client is, as the `lifecycle` field holds it. */
export const lifecycles = ["loading", "idle", "waiting", "presenting"] as const;
export type Lifecycle = (typeof lifecycles)[number];

/**
 * The model fields that the engine declares. Blocks never set them. A settled value is
 * what is true, and a shown value is what the player has been shown so far.
 */
export const engineFields: Fields = {
  lifecycle: {
    type: "text",
    about: "One of loading, idle, waiting and presenting.",
    start: "loading",
  },
  "session.currency": {
    type: "text",
    about: "The currency code of all money, as in `USD`.",
    start: "",
  },
  "session.language": {
    type: "text",
    about: "The language of the words and numbers, as in `en`.",
    start: "",
  },
  "rules.betLevels": {
    type: "data",
    about: "The bets the session allows, as money, lowest first.",
    start: [],
  },
  "rules.minimumSpinMs": {
    type: "number",
    about: "The shortest time from a spin to the end of its round.",
    start: 0,
  },
  "rules.autoplay": { type: "boolean", start: false },
  "rules.quickStop": { type: "boolean", start: false },
  "rules.turbo": { type: "boolean", start: false },
  "settled.bet": {
    type: "money",
    about: "The bet of the round.",
    start: "0",
  },
  "settled.balance": { type: "money", start: "0" },
  "settled.win": {
    type: "money",
    about: "What the whole round pays.",
    start: "0",
  },
  "settled.winMultiple": {
    type: "data",
    about:
      "What the whole round pays divided by its bet, as an exact fraction.",
    start: { numerator: "0", denominator: "1" },
  },
  "settled.celebrates": {
    type: "boolean",
    about: "True only when what the round pays is more than its bet.",
    start: false,
  },
  "settled.aboveBet": {
    type: "boolean",
    about:
      "True when the round's total so far, including the wins at or before the cursor, is strictly above its bet.",
    start: false,
  },
  "shown.bet": { type: "money", start: "0" },
  "shown.balance": { type: "money", start: "0" },
  "shown.win": { type: "money", start: "0" },
  "round.events": {
    type: "data",
    about:
      "Every event of the recorded round, with its amounts in minor units.",
    start: [],
  },
  "round.cursor": {
    type: "number",
    about: "How many of its events have been shown.",
    start: 0,
  },
};

/** Exact win-to-bet ratio in whole minor units so comparisons never round across a limit. */
export type WinMultiple = {
  readonly numerator: string;
  readonly denominator: string;
};

function gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const next = x % y;
    x = y;
    y = next;
  }
  return x === 0n ? 1n : x;
}

/** Exact reduced fraction for `win / bet`. Zero when either is zero. */
export function winMultiple(win: string, bet: string): WinMultiple {
  const num = BigInt(win);
  const den = BigInt(bet);
  if (num === 0n || den === 0n) return { numerator: "0", denominator: "1" };
  const divisor = gcd(num, den);
  return {
    numerator: String(num / divisor),
    denominator: String(den / divisor),
  };
}

/** True only when what the round pays is strictly more than its bet, compared in whole units. */
export function celebratesWin(win: string, bet: string): boolean {
  return BigInt(win) > BigInt(bet);
}

export type SettledValues = {
  readonly "settled.bet": string;
  readonly "settled.win": string;
  readonly "settled.winMultiple": WinMultiple;
  readonly "settled.celebrates": boolean;
};

/** Exact settled bet, win, winMultiple, and celebrates of a recorded round for `bet`. */
export function settledOfRound(
  round: { readonly total: string; readonly wager: string },
  bet: string,
): SettledValues {
  const win = toMinorUnits(round.total, bet, round.wager);
  if (win === undefined) {
    throw new Error(`A bet of ${bet} leaves a fraction of ${round.total}.`);
  }
  return {
    "settled.bet": bet,
    "settled.win": win,
    "settled.winMultiple": winMultiple(win, bet),
    "settled.celebrates": celebratesWin(win, bet),
  };
}

/** Per-step celebration flags written as a round advances. */
export type RoundStepFields = {
  readonly "settled.celebrates": boolean;
  readonly "settled.aboveBet": boolean;
};

/** Single source of truth for celebration flags and shown win across every event of a round. */
export interface RoundPresentation {
  readonly events: readonly RecordedEvent[];
  readonly settled: SettledValues;
  readonly hasFalls: boolean;
  readonly celebrates: boolean;
  readonly beforeLastWin: string;
  readonly initial: SettledValues & { readonly "settled.aboveBet": boolean };
  /** Celebration flags right before presenting event `index`. */
  readonly beforeEvent: (index: number) => RoundStepFields;
  /** Celebration flags and `shown.win` right after presenting events `0 .. to - 1`. */
  readonly afterStep: (
    to: number,
  ) => RoundStepFields & { readonly "shown.win": string };
}

/** Whether the round's total through event `upTo` (inclusive), counting accepted wins of any `win-rules-evaluated` before their awards, is strictly above `bet`. */
function isAboveBet(
  events: readonly RecordedEvent[],
  upTo: number,
  bet: bigint,
  cap: bigint | null,
): boolean {
  if (upTo < 0 || events.length === 0) return false;
  const end = Math.min(upTo, events.length - 1);
  let running = 0n;
  let pending: { id: string; amount: string }[] = [];
  const paid = new Set<string>();
  for (let i = 0; i <= end; i += 1) {
    const event = events[i]!;
    const { payload } = event;
    if (payload.kind === "win-rules-evaluated") {
      pending = payload.candidates
        .filter((c) => c.disposition === "accepted")
        .map((c) => ({ id: c.id, amount: c.amount }));
      paid.clear();
    } else if (payload.kind === "award-applied") {
      running = BigInt(event.runningTotal);
      paid.add(payload.id);
    }
  }
  for (const win of pending) {
    if (paid.has(win.id)) continue;
    const requested = BigInt(win.amount);
    if (cap === null) {
      running += requested;
    } else {
      const left = cap - running;
      if (left > 0n) running += requested < left ? requested : left;
    }
  }
  return running > bet;
}

/**
 * Shared celebration and monotonic-win presentation state for a recorded round at `bet`.
 * Used by both the engine walk and the workbench so neither can celebrate early or twice.
 */
export function roundPresentation(
  round: RecordedRound,
  bet: string,
  scaledEvents?: readonly RecordedEvent[],
): RoundPresentation {
  const events =
    scaledEvents ?? mustPass("The round", eventsInMinorUnits(round, bet));
  const settled = settledOfRound(round, bet);
  const betBig = BigInt(bet);
  // An opening changes the grid too, but its round is counted and celebrated like any other.
  const hasFalls = events.some(
    (event) =>
      event.payload.kind === "grid-transformed" &&
      event.payload.operation === "cascade",
  );
  const celebrates = settled["settled.celebrates"];
  let beforeLastWin = "0";
  if (hasFalls && celebrates) {
    let lastPaid = -1;
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const event = events[i]!;
      if (event.payload.kind === "award-applied" && BigInt(event.delta) > 0n) {
        lastPaid = i;
        break;
      }
    }
    if (lastPaid >= 0) {
      let waveStart = lastPaid;
      while (
        waveStart > 0 &&
        events[waveStart - 1]!.payload.kind === "award-applied"
      ) {
        waveStart -= 1;
      }
      beforeLastWin = events[waveStart - 1]?.runningTotal ?? "0";
    }
  }
  const cap =
    round.rules.cap === null
      ? null
      : (BigInt(round.rules.cap) * betBig) / BigInt(round.wager);

  return {
    events,
    settled,
    hasFalls,
    celebrates,
    beforeLastWin,
    initial: {
      ...settled,
      ...(hasFalls && { "settled.celebrates": false }),
      "settled.aboveBet": false,
    },
    beforeEvent(index) {
      const atEnd = events[index]?.payload.kind === "round-completed";
      return {
        "settled.aboveBet": isAboveBet(events, index, betBig, cap),
        "settled.celebrates": hasFalls
          ? atEnd
            ? celebrates
            : false
          : celebrates,
      };
    },
    afterStep(to) {
      const rawWin = events[to - 1]?.runningTotal ?? "0";
      const shownWin =
        hasFalls &&
        celebrates &&
        to < events.length &&
        rawWin === settled["settled.win"]
          ? beforeLastWin
          : rawWin;
      return {
        "shown.win": shownWin,
        "settled.aboveBet": isAboveBet(events, to - 1, betBig, cap),
        "settled.celebrates": hasFalls
          ? to >= events.length
            ? celebrates
            : false
          : celebrates,
      };
    },
  };
}

/** Exact comparison `multiple >= limit` without floating-point rounding. */
export function atLeastMultiple(multiple: unknown, limit: number): boolean {
  if (
    !multiple ||
    typeof multiple !== "object" ||
    !("numerator" in multiple) ||
    !("denominator" in multiple) ||
    typeof multiple.numerator !== "string" ||
    typeof multiple.denominator !== "string"
  ) {
    return false;
  }
  if (!Number.isFinite(limit)) return limit <= 0;
  if (limit <= 0) return true;
  const { numerator: limitNum, denominator: limitDen } = decimalFraction(limit);
  return (
    BigInt(multiple.numerator) * limitDen >=
    BigInt(multiple.denominator) * limitNum
  );
}

function decimalFraction(value: number): {
  numerator: bigint;
  denominator: bigint;
} {
  const text = String(value);
  const [mantissa = "0", expPart] = text.split(/[eE]/);
  const exp = expPart ? Number(expPart) : 0;
  const [whole = "0", frac = ""] = mantissa.split(".");
  const digits = `${whole}${frac}`;
  const scale = frac.length - exp;
  if (scale <= 0) {
    return {
      numerator: BigInt(digits) * 10n ** BigInt(-scale),
      denominator: 1n,
    };
  }
  return {
    numerator: BigInt(digits),
    denominator: 10n ** BigInt(scale),
  };
}
