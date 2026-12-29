import { expect, test } from "vitest";
import { score } from "../site/breed-games.js";
import { games } from "../site/calm-or-wild-games.js";

test.each([
  {
    name: "calm",
    game: games.calm,
    expectedReturn: 95.996,
    expectedHits: 43.9,
    expectedStdDev: 2.645,
    expectedMax: 111.6,
    expectedShares: [10.58, 22.93, 56.01, 4.46, 2.02],
    expected100PlusCount: null,
  },
  {
    name: "wild",
    game: games.wild,
    expectedReturn: 96.0025,
    expectedHits: 16.4,
    expectedStdDev: 13.597,
    expectedMax: 750,
    expectedShares: [2.18, 16.53, 9.03, 18.01, 50.26],
    expected100PlusCount: 210,
  },
] as const)(
  "enumerates all 100,000 stops in the $name game",
  ({ game, expectedReturn, expectedHits, expectedStdDev, expectedMax, expectedShares, expected100PlusCount }) => {
    let payoutCents = 0;
    let sumSqCents = 0;
    let hits = 0;
    let maxCents = 0;
    let count100Plus = 0;
    const bucketCents = [0, 0, 0, 0, 0];

    for (let stop = 0; stop < 100_000; stop++) {
      const reels = [
        stop % 10,
        Math.floor(stop / 10) % 10,
        Math.floor(stop / 100) % 10,
        Math.floor(stop / 1000) % 10,
        Math.floor(stop / 10000) % 10,
      ];
      const { win } = score(game, reels);
      const cents = Math.round(win * 100);
      payoutCents += cents;
      sumSqCents += cents * cents;
      if (cents > 0) {
        hits++;
        if (cents > maxCents) maxCents = cents;
        if (cents < 100) bucketCents[0]! += cents;
        else if (cents < 500) bucketCents[1]! += cents;
        else if (cents < 2000) bucketCents[2]! += cents;
        else if (cents < 10_000) bucketCents[3]! += cents;
        else {
          bucketCents[4]! += cents;
          count100Plus++;
        }
      }
    }

    expect(payoutCents / 100_000).toBe(expectedReturn);
    expect(hits / 1000).toBeCloseTo(expectedHits, 1);

    const meanCents = payoutCents / 100_000;
    const stdDev = Math.sqrt(sumSqCents / 100_000 - meanCents * meanCents) / 100;
    expect(stdDev).toBeCloseTo(expectedStdDev, 3);
    expect(maxCents / 100).toBe(expectedMax);

    bucketCents.forEach((cents, index) => {
      expect(cents / 100_000).toBeCloseTo(expectedShares[index]!, 2);
    });

    if (expected100PlusCount !== null) {
      expect(count100Plus).toBe(expected100PlusCount);
    }

    for (const strip of game.strips) {
      for (const symbol of ["c", "l", "b", "s", "d", "7"]) {
        expect(strip).toContain(symbol);
      }
    }
  },
);

test("300-spin night outcomes match the post", () => {
  let seed = 20261229;
  const next = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  function simulate(game: (typeof games)["calm"], players: number) {
    let out = 0;
    let rich = 0;
    for (let p = 0; p < players; p++) {
      let money = 100;
      for (let spin = 0; spin < 300 && money >= 1; spin++) {
        const reels = [
          Math.floor(next() * 10),
          Math.floor(next() * 10),
          Math.floor(next() * 10),
          Math.floor(next() * 10),
          Math.floor(next() * 10),
        ];
        const { win } = score(game, reels);
        money = Math.round((money - 1 + win) * 100) / 100;
      }
      if (money < 1) out++;
      if (money >= 500) rich++;
    }
    return {
      outPercent: (out / players) * 100,
      richPercent: (rich / players) * 100,
    };
  }

  const calm = simulate(games.calm, 10_000);
  const wild = simulate(games.wild, 10_000);

  expect(Math.abs(calm.outPercent - 1.24)).toBeLessThan(1);
  expect(Math.abs(wild.outPercent - 65.5)).toBeLessThan(1);
  expect(Math.abs(wild.richPercent - 6)).toBeLessThan(1);
});
