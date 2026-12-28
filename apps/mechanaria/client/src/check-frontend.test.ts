import type { Game } from "mechanaria-engine-core/document";
import { expect, it } from "vitest";
import { checkFrontend } from "./check-frontend.ts";
import { facts, game, scene } from "./game.test-support.ts";
import { statusWords } from "./status-line.ts";

const errorsOf = (change: Partial<Game>) =>
  checkFrontend({ game: { ...game, ...change }, facts, scene }).errors.map(
    ({ at }) => at,
  );

it("passes the finished game, with only the three known warnings", () => {
  const { errors, warnings } = checkFrontend({ game, facts, scene });
  expect(errors).toEqual([]);
  // The symbols, the words and the outlines, which Scenaria cannot draw yet.
  expect(warnings.map(({ rule }) => rule)).toEqual([54, 54, 54]);
});

it("refuses the game with other math, another scene or an event without an answer", () => {
  expect(errorsOf({ math: { identity: "0".repeat(64) } })).toEqual([
    "math/identity",
  ]);
  expect(
    errorsOf({ scenes: { "pocket-table": { revision: "2", plays: [] } } }),
  ).toEqual(["scenes/pocket-table/revision"]);
  const { drawn, ...others } = game.frontend.orchestrations;
  expect(drawn).toBeDefined();
  expect(
    errorsOf({ frontend: { ...game.frontend, orchestrations: others } }),
  ).toEqual(["frontend/orchestrations"]);
});

it("has every word that the page itself says, in each language", () => {
  for (const words of Object.values(game.text)) {
    expect(Object.keys(words)).toEqual(
      expect.arrayContaining(Object.values(statusWords)),
    );
  }
});
