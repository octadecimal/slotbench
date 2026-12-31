import type { Fields } from "../contract/index.ts";
import { toMinorUnits } from "../wire/money.ts";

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
