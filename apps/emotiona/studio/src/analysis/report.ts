import {
  fraction,
  type AllocationFraction,
} from "../round-contract/allocation-fraction";

export const wager = 1_000_000n;

export interface WeightedReturn {
  readonly payout: bigint;
  readonly probability: AllocationFraction;
}

export const ranges = [
  { label: "0×", lower: 0n },
  { label: "<1×", lower: 1n },
  { label: "1–5×", lower: wager },
  { label: "5–20×", lower: 5n * wager },
  { label: "20–100×", lower: 20n * wager },
  { label: "100×+", lower: 100n * wager },
];

export function rangesForWager(wagerCost: bigint = wager) {
  if (wagerCost === wager) return ranges;
  return [
    { label: "0×", lower: 0n },
    { label: "<1× cost", lower: 1n },
    { label: "1–5× cost", lower: wagerCost },
    { label: "5–20× cost", lower: 5n * wagerCost },
    { label: "20–100× cost", lower: 20n * wagerCost },
    { label: "100×+ cost", lower: 100n * wagerCost },
  ];
}

export interface ScientificNumber {
  readonly coefficient: number;
  readonly exponent: number;
}

function normalized(coefficient: number, exponent: number): ScientificNumber {
  if (!coefficient) return { coefficient: 0, exponent: 0 };
  const shift = Math.floor(Math.log10(Math.abs(coefficient)));
  return { coefficient: coefficient / 10 ** shift, exponent: exponent + shift };
}

export function scientific({ numerator, denominator }: AllocationFraction) {
  if (numerator === 0n) return { coefficient: 0, exponent: 0 };
  // Keep the leading 53 bits of each integer. Converting the whole ratio to
  // decimal for each visible payout would repeat work on tens of thousands of bits.
  const leading = (value: bigint) => {
    const shift = Math.max(0, value.toString(2).length - 53);
    return [Number(value >> BigInt(shift)), shift] as const;
  };
  const [n, nPower] = leading(numerator);
  const [d, dPower] = leading(denominator);
  const decimalPower = (nPower - dPower) * Math.log10(2);
  const exponent = Math.floor(decimalPower);
  return normalized((n / d) * 10 ** (decimalPower - exponent), exponent);
}

function root(value: AllocationFraction) {
  const { coefficient, exponent } = scientific(value);
  const half = Math.floor(exponent / 2);
  return normalized(Math.sqrt(coefficient * 10 ** (exponent - 2 * half)), half);
}

export function approximate(value: AllocationFraction) {
  const { coefficient, exponent } = scientific(value);
  return coefficient * 10 ** exponent;
}

export function combineDenominators(left: bigint, right: bigint) {
  return left % right === 0n ? left : fraction(left, right).numerator * right;
}

interface Tickets {
  readonly payout: bigint;
  readonly tickets: bigint;
}

function quantiles(rows: readonly Tickets[], denominator: bigint) {
  const thresholds = [50n, 95n, 99n];
  let cumulative = 0n;
  let index = 0;
  const result: bigint[] = [];
  for (const row of rows) {
    cumulative += row.tickets;
    let next = thresholds[index];
    while (next !== undefined && cumulative * 100n >= next * denominator) {
      result.push(row.payout);
      next = thresholds[++index];
    }
    if (next === undefined) break;
  }
  return result;
}

export function summarize(
  weights: readonly WeightedReturn[],
  cap: bigint,
  denominator = weights.reduce(
    (common, { probability }) =>
      probability.numerator
        ? combineDenominators(common, probability.denominator)
        : common,
    1n,
  ),
  wagerCost: bigint = wager,
) {
  const effectiveWager = wagerCost > 0n ? wagerCost : wager;
  const activeRanges = rangesForWager(effectiveWager);
  const rows = weights
    .filter(({ probability }) => probability.numerator > 0n)
    .map(({ payout, probability }) => ({
      payout,
      tickets: (denominator / probability.denominator) * probability.numerator,
    }))
    .sort((a, b) => (a.payout < b.payout ? -1 : a.payout > b.payout ? 1 : 0));

  let mass = 0n;
  let first = 0n;
  let second = 0n;
  let third = 0n;
  let profit = 0n;
  let breakEven = 0n;
  let partialReturn = 0n;
  let capFrequency = 0n;
  for (const { payout, tickets } of rows) {
    mass += tickets;
    const weightedPayout = tickets * payout;
    const weightedSquare = weightedPayout * payout;
    first += weightedPayout;
    second += weightedSquare;
    third += weightedSquare * payout;
    if (payout > effectiveWager) profit += tickets;
    else if (payout === effectiveWager) breakEven += tickets;
    else if (payout > 0n) partialReturn += tickets;
    if (payout >= cap) capFrequency += tickets;
  }

  // With D tickets and raw sums M_k, the variance numerator is D M_2 − M_1².
  // Each exact return contributes t (D x − M_1)² / (D (D M_2 − M_1²)).
  // Keeping the common denominator avoids reducing a large ratio per outcome.
  const complete = mass === denominator;
  const scale = denominator * effectiveWager;
  const rtp = fraction(first, scale);
  const varianceNumerator = complete ? denominator * second - first ** 2n : 0n;
  const variance = complete ? fraction(varianceNumerator, scale ** 2n) : null;
  const varianceShare =
    varianceNumerator > 0n ? denominator * varianceNumerator : null;
  const thirdCentral =
    varianceShare === null
      ? 0n
      : denominator ** 2n * third -
        3n * denominator * first * second +
        2n * first ** 3n;
  const magnitude =
    varianceShare === null
      ? null
      : root({
          numerator: thirdCentral ** 2n,
          denominator: varianceNumerator ** 3n,
        });
  const skew =
    magnitude && thirdCentral < 0n
      ? { ...magnitude, coefficient: -magnitude.coefficient }
      : magnitude;

  return {
    wager: effectiveWager,
    coverage: fraction(mass, denominator),
    missing: fraction(denominator - mass, denominator),
    rtp,
    mean: complete ? rtp : null,
    variance,
    standardDeviation: variance === null ? null : root(variance),
    coefficientOfVariation:
      complete && first > 0n
        ? root({ numerator: varianceNumerator, denominator: first ** 2n })
        : null,
    skew,
    hit: fraction(profit + breakEven + partialReturn, denominator),
    profit: fraction(profit, denominator),
    breakEven: fraction(breakEven, denominator),
    partialReturn: fraction(partialReturn, denominator),
    maximum: rows.at(-1)?.payout ?? null,
    capFrequency: fraction(capFrequency, denominator),
    quantiles: complete ? quantiles(rows, denominator) : null,
    ranges: activeRanges.map((range, index) => {
      const upper = activeRanges[index + 1]?.lower;
      let rangeMass = 0n;
      let rangeTotal = 0n;
      let rangeSquaredResiduals = 0n;
      const returns = rows
        .filter(
          ({ payout }) =>
            payout >= range.lower && (upper === undefined || payout < upper),
        )
        .map(({ payout, tickets }) => {
          const weightedPayout = tickets * payout;
          const squaredResidual =
            varianceShare === null
              ? 0n
              : tickets * (denominator * payout - first) ** 2n;
          rangeMass += tickets;
          rangeTotal += weightedPayout;
          rangeSquaredResiduals += squaredResidual;
          return {
            payout,
            probability: { numerator: tickets, denominator },
            rtp: { numerator: weightedPayout, denominator: scale },
            mean: fraction(payout, effectiveWager),
            varianceShare:
              varianceShare === null
                ? null
                : { numerator: squaredResidual, denominator: varianceShare },
          };
        });
      return {
        probability: fraction(rangeMass, denominator),
        rtp: fraction(rangeTotal, scale),
        mean:
          rangeMass === 0n
            ? null
            : fraction(rangeTotal, rangeMass * effectiveWager),
        varianceShare:
          varianceShare === null
            ? null
            : { numerator: rangeSquaredResiduals, denominator: varianceShare },
        returns,
      };
    }),
  };
}

export type ReturnSummary = ReturnType<typeof summarize>;
