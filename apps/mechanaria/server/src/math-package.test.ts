import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  PoolSampler,
  verifyArchive,
  type VerifiedRunArchive,
  type VerifiedV1Archive,
} from "@emotiona/consumer";
import { createStandInRandom } from "mechanaria-engine-core/systems/backend/random/stand-in";
import {
  acceptArchive,
  mustPayWholeUnits,
  readMathPackage,
} from "mechanaria-round-picker-backend";
import facts from "mechanaria-pocket-lines/math/facts.json" with { type: "json" };
import identity from "mechanaria-pocket-lines/math/identity.json" with { type: "json" };
import { describe, expect, it } from "vitest";

// This is the one project that may import both the picker and the game's library.
const bytes = new Uint8Array(
  readFileSync(
    fileURLToPath(
      import.meta.resolve("mechanaria-pocket-lines/math/pocket-lines.tar"),
    ),
  ),
);
const pinned = identity.mathHash;
const verified = verifyArchive(bytes);
if (!verified.ok || verified.archive.kind !== "run-package") {
  throw new Error("The committed package is not a seeded one.");
}
const archive: VerifiedRunArchive = verified.archive;
const math = readMathPackage(bytes, pinned);

it("has the committed math facts of the game", () => {
  // The client's game check reads the committed copy, because it cannot read a package.
  // Change the package first, then `facts.json` to what this expects.
  expect(facts).toEqual(math.facts);
});

describe("a pick", () => {
  it("gives the same rounds as the reader's own sampler, with one seed", () => {
    const [ours, theirs] = [createStandInRandom(7), createStandInRandom(7)];
    const sampler = new PoolSampler(archive);
    const picked = Array.from({ length: 200 }, () =>
      math.pick((length) => ours.system.bytes(length)),
    );
    expect(picked).toEqual(
      Array.from(
        { length: 200 },
        () =>
          sampler.sampleRandom((length) => theirs.system.bytes(length)).round,
      ),
    );
    // So that a picker that always gives one round fails here.
    expect(new Set(picked).size).toBeGreaterThan(20);
  });
});

describe("a server refuses a package that", () => {
  it.each([0, 600, 20_000, bytes.length - 1100])(
    "is damaged at byte %i",
    (at) => {
      const damaged = Uint8Array.from(bytes);
      damaged[at] = (damaged[at] ?? 0) ^ 1;
      expect(() => readMathPackage(damaged, pinned)).toThrow(
        /^The math package is damaged \(\w+\): /,
      );
    },
  );

  it("is cut off", () => {
    expect(() => readMathPackage(bytes.subarray(0, 5000), pinned)).toThrow(
      "damaged",
    );
  });

  it("is not the one that the game pins", () => {
    expect(() => readMathPackage(bytes, "0".repeat(64))).toThrow(
      `The game is made for the math ${"0".repeat(64)}, and this is ${pinned}.`,
    );
  });

  const event = archive.rounds[0];
  const unknownEvent = JSON.parse(
    JSON.stringify(event).replace('"kind":"drawn"', '"kind":"cells-revealed"'),
  ) as VerifiedRunArchive["rounds"][number];
  const illustration: VerifiedV1Archive = {
    kind: "v1-illustrative",
    version: 1,
    provenance: {
      runId: "run",
      revisionId: "revision",
      definitionId: "definition",
      snapshotId: "snapshot",
      definitionVersion: 1,
      snapshotVersion: 1,
      evaluatorVersion: 1,
      streamId: "stream",
      streamVersion: 1,
      roundVersion: 1,
    },
    snapshot: {
      version: 1,
      id: "snapshot",
      evaluatorVersion: 1,
      definition: {
        version: 1,
        id: "definition",
        modeId: "base",
        symbols: ["cherry"],
        strips: [["cherry"]],
        lines: [],
        awards: [],
      },
    },
    pool: [],
    rounds: [],
    payoutWeights: new Map(),
    totalWeight: 0n,
    hitWeight: 0n,
    weightedReturn: 0n,
    hitRate: archive.odds.hitRate,
    rtp: archive.odds.rtp,
    eventCount: 0,
    files: [],
  };
  it.each([
    ["is an illustration", illustration, "It is an illustration"],
    [
      "is for development",
      { ...archive, packageKind: "development" },
      'the kind "development"',
    ],
    [
      "lacks seeds",
      {
        ...archive,
        seedShortfalls: [
          { scope: "exact", lower: 0n, upper: 0n, required: 2n, actual: 1n },
        ],
      },
      "fewer seeds",
    ],
    [
      "requires a capability",
      { ...archive, requiredEventCapabilities: ["locked-coins"] },
      "It requires locked-coins",
    ],
    [
      "requires feature-transitions",
      { ...archive, requiredEventCapabilities: ["feature-transitions"] },
      "It requires feature-transitions",
    ],
    [
      "holds an event of another kind",
      { ...archive, rounds: [unknownEvent, ...archive.rounds.slice(1)] },
      /Its round 0, at events\/\d+\/payload.*"cells-revealed" is not carried/,
    ],
  ] as const)("%s", (_, made, reason) => {
    expect(() => acceptArchive(made, pinned)).toThrow(reason);
  });

  it("accepts grid-transformations capability", () => {
    expect(() =>
      acceptArchive(
        { ...archive, requiredEventCapabilities: ["grid-transformations"] },
        pinned,
      ),
    ).not.toThrow();
  });
});

it("pays whole minor units at the lowest bet there is", () => {
  expect(() => mustPayWholeUnits(math, ["1"])).not.toThrow();
});
