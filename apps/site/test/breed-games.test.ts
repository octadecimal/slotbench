import { expect, test } from "vitest";
import { games, score } from "../site/breed-games.js";

test.each([
  ["before", games[0], 11.5975, 22.6],
  ["after", games[1], 95.867, 35.3],
] as const)("enumerates all 100,000 stops in the %s game", (_label, game, expectedReturn, expectedHits) => {
  let payout = 0;
  let hits = 0;
  for (let stop = 0; stop < 100_000; stop++) {
    const reels = Array.from({ length: 5 }, (_, reel) => Math.floor(stop / 10 ** reel) % 10);
    const { win } = score(game, reels);
    payout += Math.round(win * 100);
    if (win > 0) hits++;
  }
  expect(payout / 100_000).toBe(expectedReturn);
  expect(hits / 1000).toBeCloseTo(expectedHits, 1);
});
