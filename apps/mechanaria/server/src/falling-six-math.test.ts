import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  PoolSampler,
  verifyArchive,
  type VerifiedRunArchive,
} from "@emotiona/consumer";
import { createClock } from "mechanaria-engine-backend/systems/clock";
import { createRandom } from "mechanaria-engine-backend/systems/random";
import { mustPass } from "mechanaria-engine-core/contract";
import { checkGame } from "mechanaria-engine-core/document";
import { createStandInRandom } from "mechanaria-engine-core/systems/backend/random/stand-in";
import { runStorage } from "mechanaria-engine-core/systems/backend/storage";
import { checkRecordedRound } from "mechanaria-engine-core/wire";
import pocketLines from "mechanaria-pocket-lines/game.json" with { type: "json" };
import {
  mustPayWholeUnits,
  readMathPackage,
} from "mechanaria-round-picker-backend";
import facts from "mechanaria-falling-six/math/facts.json" with { type: "json" };
import identity from "mechanaria-falling-six/math/identity.json" with { type: "json" };
import { describe, expect, it } from "vitest";
import { createOperator } from "./operator.ts";
import { registryFor } from "./registry.ts";

const bytes = new Uint8Array(
  readFileSync(
    fileURLToPath(
      import.meta.resolve("mechanaria-falling-six/math/falling-six.tar"),
    ),
  ),
);
const verified = verifyArchive(bytes);
if (!verified.ok || verified.archive.kind !== "run-package") {
  throw new Error("The committed package is not a seeded one.");
}
const archive: VerifiedRunArchive = verified.archive;
const math = readMathPackage(bytes, identity.mathHash);

it("accepts the falling-six package and matches the committed math facts", () => {
  expect(facts).toEqual(math.facts);
});

it("validates every round in the falling-six package through checkRecordedRound", () => {
  expect(math.rounds.length).toBeGreaterThanOrEqual(200);
  for (const round of math.rounds) {
    expect(checkRecordedRound(round).ok).toBe(true);
  }
});

it("computes RTP, hit rate, 3+ wins in a row, and max falls from the package weights", () => {
  const totalWeight = math.weights.reduce((sum, w) => sum + w, 0n);
  expect(totalWeight).toBeGreaterThan(0n);

  let weightedReturn = 0n;
  let hitWeight = 0n;
  let threePlusWeight = 0n;
  let maxFalls = 0;

  for (let i = 0; i < math.rounds.length; i++) {
    const round = math.rounds[i]!;
    const weight = math.weights[i]!;
    const total = BigInt(round.total);
    const wager = BigInt(round.wager);

    weightedReturn += weight * total;
    if (total > 0n) hitWeight += weight;

    const winningWaves = round.events.filter(
      (e) =>
        e.payload.kind === "win-rules-evaluated" &&
        e.payload.candidates.some((c) => c.disposition === "accepted"),
    ).length;
    if (winningWaves >= 3) threePlusWeight += weight;

    const falls = round.events.filter(
      (e) => e.payload.kind === "grid-transformed",
    ).length;
    if (falls > maxFalls) maxFalls = falls;

    // Every round uses the same wager here, so check RTP in exact wager units.
    expect(wager).toBe(1_000_000n);
  }

  // Paid back exactly 96% (24/25)
  expect(weightedReturn * 25n).toBe(totalWeight * 1_000_000n * 24n);

  // Hit rate between 35% and 50%
  const hitRate = Number(hitWeight) / Number(totalWeight);
  expect(hitRate).toBeGreaterThanOrEqual(0.35);
  expect(hitRate).toBeLessThanOrEqual(0.5);

  // At least 1 in 15 rounds has 3 or more wins in a row
  expect(threePlusWeight * 15n).toBeGreaterThanOrEqual(totalWeight);

  // No round reaches the eighth fall
  expect(maxFalls).toBeLessThanOrEqual(7);
});

it("samples rounds matching the reader's own sampler", () => {
  const [ours, theirs] = [createStandInRandom(7), createStandInRandom(7)];
  const sampler = new PoolSampler(archive);
  const picked = Array.from({ length: 200 }, () =>
    math.pick((length) => ours.system.bytes(length)),
  );
  expect(picked).toEqual(
    Array.from(
      { length: 200 },
      () => sampler.sampleRandom((length) => theirs.system.bytes(length)).round,
    ),
  );
  expect(new Set(picked).size).toBeGreaterThan(20);
});

describe("Pocket Lines bet levels", () => {
  it("pays whole minor units at every bet level Pocket Lines offers", () => {
    const game = mustPass("The game", checkGame(pocketLines));
    const { rules } = createOperator({
      game,
      libraries: registryFor(math),
      systems: [
        runStorage([], () => Promise.resolve()),
        createClock(),
        createRandom(),
      ],
      pickFailed: () => {},
    });
    expect(rules.betLevels.length).toBeGreaterThan(0);
    expect(() => mustPayWholeUnits(math, rules.betLevels)).not.toThrow();
  });
});
