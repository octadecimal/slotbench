import {
  PoolSampler,
  verifyArchive,
  type VerifiedArchive,
} from "@emotiona/consumer";
import { mustPass } from "mechanaria-engine-core/contract";
import { checkMathFacts, type MathFacts } from "mechanaria-engine-core/math";
import {
  checkRecordedRound,
  eventKinds,
  eventsInMinorUnits,
  type RecordedRound,
} from "mechanaria-engine-core/wire";

/** A math package that a server may play with. */
export interface MathPackage {
  readonly facts: MathFacts;
  /** Every round that can be picked. */
  readonly rounds: readonly RecordedRound[];
  /** Exact common-denominator whole-number weight of each round in `rounds`. */
  readonly weights: readonly bigint[];
  /** Picks one. Each is exactly as likely as the package says. */
  pick(bytes: (length: number) => Uint8Array): RecordedRound;
}

/**
 * Reads a package and checks all of it. Throws, with the reason, when it is damaged, or
 * is not one that a server may play with, or is not the one that the game pins.
 */
export function readMathPackage(
  bytes: Uint8Array,
  pinnedIdentity: string,
): MathPackage {
  const verified = verifyArchive(bytes);
  if (!verified.ok) {
    const { stage, message } = verified.error;
    throw new Error(`The math package is damaged (${stage}): ${message}`);
  }
  return acceptArchive(verified.archive, pinnedIdentity);
}

/** The rules for a package that the reader has found to be whole. */
export function acceptArchive(
  archive: VerifiedArchive,
  pinnedIdentity: string,
): MathPackage {
  const refuse = (reason: string) =>
    new Error(`The math package cannot be used. ${reason}`);

  if (archive.kind !== "run-package") {
    throw refuse("It is an illustration, and has no seeded rounds.");
  }
  if (archive.packageKind !== "verified") {
    throw refuse(`It is of the kind "${archive.packageKind}", not "verified".`);
  }
  if (archive.seedShortfalls.length > 0) {
    throw refuse("It has fewer seeds than its plan asks for.");
  }
  const unsupportedCapabilities = archive.requiredEventCapabilities.filter(
    (capability) => capability !== "grid-transformations",
  );
  if (unsupportedCapabilities.length > 0) {
    throw refuse(
      `It requires ${unsupportedCapabilities.join(", ")}, which this server does not have.`,
    );
  }
  if (archive.mathHash !== pinnedIdentity) {
    throw refuse(
      `The game is made for the math ${pinnedIdentity}, and this is ${archive.mathHash}.`,
    );
  }
  const { symbols, dimensions, modeIds } = archive.math;
  const rounds = archive.rounds.map((round, index) => {
    const checked = checkRecordedRound(round);
    if (!checked.ok) {
      const [first] = checked.problems;
      throw refuse(`Its round ${index}, at ${first?.at}: ${first?.message}`);
    }
    const roundGrid =
      checked.value.dimensions ??
      (() => {
        const revealed = checked.value.events.find(
          (e) => e.payload.kind === "grid-revealed",
        );
        if (
          revealed?.payload.kind === "grid-revealed" &&
          revealed.payload.columns.length > 0
        ) {
          return {
            reels: revealed.payload.columns.length,
            rows: revealed.payload.columns[0]?.length ?? 0,
          };
        }
        return undefined;
      })();
    if (
      roundGrid &&
      (roundGrid.reels !== dimensions.reels ||
        roundGrid.rows !== dimensions.rows)
    ) {
      throw refuse(
        `Its round ${index} has dimensions ${roundGrid.reels} by ${roundGrid.rows}, which differ from the math's ${dimensions.reels} by ${dimensions.rows}.`,
      );
    }
    return checked.value;
  });

  const occurring = new Set(
    rounds.flatMap(({ events }) => events.map(({ payload }) => payload.kind)),
  );
  const facts = mustPass(
    "What the math package says of itself",
    checkMathFacts({
      identity: archive.mathHash,
      symbols,
      grid: { reels: dimensions.reels, rows: dimensions.rows },
      modes: modeIds,
      events: eventKinds.filter((kind) => occurring.has(kind)),
    }),
  );
  const sampler = new PoolSampler(archive);
  const weights = archive.pool.map(
    ({ weight }) =>
      (sampler.totalWeight / weight.denominator) * weight.numerator,
  );
  return {
    facts,
    rounds,
    weights,
    pick(bytes) {
      const { poolIndex } = sampler.sampleRandom(bytes);
      const round = rounds[poolIndex];
      if (!round) throw new Error(`The package has no round ${poolIndex}.`);
      return round;
    },
  };
}

/**
 * Throws when a bet would leave a fraction of a minor unit for any amount of any round.
 * Paying it would then mean rounding, and the math would no longer be right.
 */
export function mustPayWholeUnits(
  { rounds }: Pick<MathPackage, "rounds">,
  betLevels: readonly string[],
): void {
  for (const bet of betLevels) {
    for (const [index, round] of rounds.entries()) {
      const converted = eventsInMinorUnits(round, bet);
      if (converted.ok) continue;
      const [first] = converted.problems;
      throw new Error(
        `The bet level ${bet} cannot be offered. In round ${index} of the math package, at ${first?.at}: ${first?.message}`,
      );
    }
  }
}
