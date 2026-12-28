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
import pocketLines from "mechanaria-pocket-lines/game.json" with { type: "json" };
import {
  mustPayWholeUnits,
  readMathPackage,
} from "mechanaria-round-picker-backend";
import facts from "mechanaria-sample-six/math/facts.json" with { type: "json" };
import identity from "mechanaria-sample-six/math/identity.json" with { type: "json" };
import { describe, expect, it } from "vitest";
import { createOperator } from "./operator.ts";
import { registryFor } from "./registry.ts";

const bytes = new Uint8Array(
  readFileSync(
    fileURLToPath(
      import.meta.resolve("mechanaria-sample-six/math/sample-six.tar"),
    ),
  ),
);
const verified = verifyArchive(bytes);
if (!verified.ok || verified.archive.kind !== "run-package") {
  throw new Error("The committed package is not a seeded one.");
}
const archive: VerifiedRunArchive = verified.archive;
const math = readMathPackage(bytes, identity.mathHash);

it("accepts the sample-six package and matches the committed math facts", () => {
  expect(facts).toEqual(math.facts);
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
