import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createWeightedSampler } from "mechanaria-engine-core/wire";
import { describe, expect, it } from "vitest";
import { prepareStandaloneData, readGameFolder } from "./index.ts";

const sampleSix = fileURLToPath(
  new URL("../../../games/sample-six/", import.meta.url),
);

/** Deterministic seeded byte stream (SHA-256 counter mode) for parity & distribution proofs. */
function makeSeededStream(seed: string) {
  let counter = 0;
  let pool = Buffer.alloc(0);
  let offset = 0;
  return (length: number): Uint8Array => {
    const out = new Uint8Array(length);
    let written = 0;
    while (written < length) {
      if (offset >= pool.length) {
        pool = createHash("sha256").update(`${seed}:${counter++}`).digest();
        offset = 0;
      }
      const take = Math.min(length - written, pool.length - offset);
      out.set(pool.subarray(offset, offset + take), written);
      offset += take;
      written += take;
    }
    return out;
  };
}

describe("standalone build preparation and weighted draw parity", () => {
  it("produces identical rounds as the server's PoolSampler from one seeded source", async () => {
    const opened = await readGameFolder(sampleSix);
    const data = prepareStandaloneData(opened);
    const browserSampler = createWeightedSampler(data.weights);

    const serverBytes = makeSeededStream("mechanaria-parity-seed-2026");
    const browserBytes = makeSeededStream("mechanaria-parity-seed-2026");

    for (let i = 0; i < 1_000; i += 1) {
      const serverRound = opened.math.pick(serverBytes);
      const browserIdx = browserSampler.pickIndex(browserBytes);
      expect(data.rounds[browserIdx]).toEqual(serverRound);
    }
  });

  it("matches expected round weights and RTP within expected spread over 100,000 draws", async () => {
    const opened = await readGameFolder(sampleSix);
    const data = prepareStandaloneData(opened);
    const sampler = createWeightedSampler(data.weights);
    const bytes = makeSeededStream("mechanaria-100k-distribution-seed");

    const draws = 100_000;
    const counts = new Uint32Array(data.rounds.length);
    const payouts = data.rounds.map(
      (r) => Number(BigInt(r.total)) / Number(BigInt(r.wager)),
    );

    let sumReturn = 0;
    for (let i = 0; i < draws; i += 1) {
      const idx = sampler.pickIndex(bytes);
      counts[idx] = (counts[idx] ?? 0) + 1;
      sumReturn += payouts[idx]!;
    }

    const totalWeightNum = Number(sampler.totalWeight);
    let expectedRtp = 0;
    let expectedSecondMoment = 0;
    let chiSquare = 0;
    let binExpected = 0;
    let binObserved = 0;
    let bins = 0;

    for (let i = 0; i < data.rounds.length; i += 1) {
      const prob = Number(sampler.weights[i]!) / totalWeightNum;
      expectedRtp += prob * payouts[i]!;
      expectedSecondMoment += prob * payouts[i]! * payouts[i]!;

      // Group tiny-tail rounds so every chi-square bin has expected count >= 20.
      binExpected += prob * draws;
      binObserved += counts[i]!;
      if (binExpected >= 20) {
        const diff = binObserved - binExpected;
        chiSquare += (diff * diff) / binExpected;
        bins += 1;
        binExpected = 0;
        binObserved = 0;
      }
    }
    if (binExpected > 0) {
      const diff = binObserved - binExpected;
      chiSquare += (diff * diff) / binExpected;
      bins += 1;
    }

    const variance = expectedSecondMoment - expectedRtp * expectedRtp;
    const stdError = Math.sqrt(variance / draws);
    const observedRtp = sumReturn / draws;

    expect(Math.abs(observedRtp - expectedRtp)).toBeLessThan(3.5 * stdError);
    // Chi-square z-score approximation for degrees of freedom df = bins - 1.
    const df = Math.max(1, bins - 1);
    const chiZ = (chiSquare - df) / Math.sqrt(2 * df);
    expect(Math.abs(chiZ)).toBeLessThan(4);
  });

  it("refuses a bet level that leaves a fraction of a cent and refuses damaged packages", async () => {
    const temp = await mkdtemp(join(tmpdir(), "mechanaria-standalone-check-"));
    try {
      const folder = join(temp, "s6");
      await mkdir(folder);
      await Promise.all(
        ["game.json", "scene", "assets", "math", "page.json"].map((part) =>
          cp(join(sampleSix, part), join(folder, part), { recursive: true }),
        ),
      );
      const gamePath = join(folder, "game.json");
      const raw = JSON.parse(await readFile(gamePath, "utf8")) as {
        backend: {
          children: { operator: { settings: Record<string, unknown> } };
        };
      };
      // Bet level 1 leaves 0.5 minor units on a half-wager (500_000 / 1_000_000) award.
      raw.backend.children.operator.settings["betLevels"] = "1 100";
      await writeFile(gamePath, JSON.stringify(raw));

      const opened = await readGameFolder(folder);
      const firstRound = opened.math.rounds[0]!;
      const halfUnitRound = {
        ...firstRound,
        total: "500000",
        events: firstRound.events.map((ev, i) =>
          i === 0 ? { ...ev, delta: "500000", runningTotal: "500000" } : ev,
        ),
      };
      expect(() =>
        prepareStandaloneData({
          ...opened,
          math: {
            ...opened.math,
            rounds: [halfUnitRound, ...opened.math.rounds.slice(1)],
          },
        }),
      ).toThrow(/The bet level 1 cannot be offered/);

      // Refuses non-play-money operators.
      expect(() =>
        prepareStandaloneData({
          ...opened,
          game: {
            ...opened.game,
            backend: {
              ...opened.game.backend,
              children: {
                operator: {
                  library: "mechanaria-real-money-operator-backend",
                  version: "0.1.0",
                  settings: {},
                  references: {},
                  orchestrations: {},
                },
              },
            },
          },
        }),
      ).toThrow(/never takes a real-money wallet/);

      // Damaged archive is refused at readGameFolder before standalone packaging.
      await writeFile(join(folder, "math/sample-six.tar"), "corrupted");
      await expect(readGameFolder(folder)).rejects.toThrow(/damaged/);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });
});
