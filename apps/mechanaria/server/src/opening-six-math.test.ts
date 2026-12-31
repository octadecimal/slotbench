import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { verifyArchive } from "@emotiona/consumer";
import { createClock } from "mechanaria-engine-backend/systems/clock";
import { createRandom } from "mechanaria-engine-backend/systems/random";
import { mustPass } from "mechanaria-engine-core/contract";
import { checkGame } from "mechanaria-engine-core/document";
import { runStorage } from "mechanaria-engine-core/systems/backend/storage";
import {
  checkRecordedRound,
  type RecordedRound,
} from "mechanaria-engine-core/wire";
import game from "mechanaria-opening-six/game.json" with { type: "json" };
import facts from "mechanaria-opening-six/math/facts.json" with { type: "json" };
import identity from "mechanaria-opening-six/math/identity.json" with { type: "json" };
import {
  mustPayWholeUnits,
  readMathPackage,
} from "mechanaria-round-picker-backend";
import { describe, expect, it } from "vitest";
import { createOperator } from "./operator.ts";
import { registryFor } from "./registry.ts";

const bytes = new Uint8Array(
  readFileSync(
    fileURLToPath(
      import.meta.resolve("mechanaria-opening-six/math/opening-six.tar"),
    ),
  ),
);
const math = readMathPackage(bytes, identity.mathHash);

/** The reels that are one symbol from top to bottom once the reels have opened. */
function openReels(round: RecordedRound): number {
  for (const { payload } of round.events) {
    if (payload.kind !== "grid-transformed") continue;
    return payload.after.filter((reel) => reel.every((id) => id === "top"))
      .length;
  }
  return 0;
}

it("is accepted by Emotiona's reader and by Mechanaria's, with the committed facts", () => {
  const verified = verifyArchive(bytes);
  expect(verified.ok && verified.archive.kind).toBe("run-package");
  expect(facts).toEqual(math.facts);
  for (const round of math.rounds) {
    expect(checkRecordedRound(round)).toMatchObject({ ok: true });
  }
});

it("pays back 96%, pays in 25% to 35% of rounds and opens in one of 4 to 6", () => {
  let total = 0n;
  let returned = 0n;
  let paying = 0n;
  let opening = 0n;
  const opened = new Set<number>();
  for (const [index, round] of math.rounds.entries()) {
    const weight = math.weights[index]!;
    expect(round.wager).toBe("1000000");
    total += weight;
    returned += weight * BigInt(round.total);
    if (BigInt(round.total) > 0n) paying += weight;
    if (openReels(round) > 0) opening += weight;
    opened.add(openReels(round));
  }
  expect(returned * 25n).toBe(total * 1_000_000n * 24n);
  expect(paying * 4n).toBeGreaterThanOrEqual(total);
  expect(paying * 20n).toBeLessThanOrEqual(total * 7n);
  expect(opening * 6n).toBeGreaterThanOrEqual(total);
  expect(opening * 4n).toBeLessThanOrEqual(total);
  expect([...opened].sort()).toEqual([0, 1, 2, 3]);
  expect(
    new Set(math.rounds.map((round) => JSON.stringify(round.events))).size,
  ).toBeGreaterThanOrEqual(200);
  expect(bytes.length).toBeLessThanOrEqual(2 * 1024 * 1024);
});

describe("the server's start", () => {
  it("pays whole minor units at every bet level the game offers", () => {
    const { rules } = createOperator({
      game: mustPass("The game", checkGame(game)),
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
