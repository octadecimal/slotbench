import type { Game } from "mechanaria-engine-core/document";
import { expect, it } from "vitest";
import { checkFrontend } from "./check-frontend.ts";
import { facts, game, scene } from "./game.test-support.ts";
import { statusWords } from "./status-line.ts";

const errorsOf = (change: Partial<Game>) =>
  checkFrontend({ game: { ...game, ...change }, facts, scene }).errors.map(
    ({ at }) => at,
  );

it("passes the finished game, with only the five known warnings", () => {
  const { errors, warnings } = checkFrontend({ game, facts, scene });
  expect(errors).toEqual([]);
  // Pocket Lines opens no reel, so it has no tall picture, none beneath one and
  // no start of a wave. The words and the outlines, which Scenaria cannot draw.
  expect(warnings.map(({ rule }) => rule)).toEqual([30, 30, 30, 54, 54]);
});

it("refuses the game with other math, another scene or an event without an answer", () => {
  expect(errorsOf({ math: { identity: "0".repeat(64) } })).toEqual([
    "math/identity",
  ]);
  expect(
    errorsOf({ scenes: { "pocket-table": { revision: "3", plays: [] } } }),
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

it("reports an unknown look at its call and includes the scene's drawing warnings", () => {
  const changed: Game = {
    ...game,
    frontend: {
      ...game.frontend,
      orchestrations: {
        ...game.frontend.orchestrations,
        lookAtStart: {
          title: "Change the look",
          on: { round: "round-started" },
          phase: "before",
          do: [
            {
              block: "call",
              target: "stage",
              trigger: "setLook",
              wait: true,
              with: {
                scene: { value: "pocket-table" },
                look: { value: "missing" },
              },
            },
          ],
        },
      },
    },
  };
  const check = checkFrontend({
    game: changed,
    facts,
    scene: {
      ...scene,
      warnings: [
        {
          kind: "missing-portrait-look-picture",
          elementId: "table",
          lookId: "bonus",
          message: "Missing upright bonus table.",
        },
      ],
    },
  });
  expect(check.errors).toContainEqual({
    rule: 18,
    at: "frontend/orchestrations/lookAtStart/do/0/with/look/value",
    message: 'The scene "pocket-table" has no look "missing".',
  });
  expect(check.warnings).toContainEqual({
    rule: "schema",
    at: "scenes/pocket-table",
    message: "Missing upright bonus table.",
  });
});
