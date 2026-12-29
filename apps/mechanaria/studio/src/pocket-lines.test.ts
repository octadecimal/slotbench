import { mustPass } from "mechanaria-engine-core/contract";
import { checkGame } from "mechanaria-engine-core/document";
import { engineFields } from "mechanaria-engine-core/engine";
import { gameCheck } from "mechanaria-engine-core/game-check";
import { checkMathFacts } from "mechanaria-engine-core/math";
import { clock } from "mechanaria-engine-core/systems/clock";
import { assets } from "mechanaria-engine-core/systems/frontend/assets";
import { audio } from "mechanaria-engine-core/systems/frontend/audio";
import { input } from "mechanaria-engine-core/systems/frontend/input";
import { network } from "mechanaria-engine-core/systems/frontend/network";
import { stage } from "mechanaria-engine-core/systems/frontend/stage";
import document from "mechanaria-pocket-lines/game.json" with { type: "json" };
import facts from "mechanaria-pocket-lines/math/facts.json" with { type: "json" };
import identity from "mechanaria-pocket-lines/math/identity.json" with { type: "json" };
import { readScenes } from "mechanaria-studio-preview";
import { expect, it } from "vitest";
import { motions, rounds, scenes } from "./pocket-lines.ts";
import { registry } from "./registry.ts";

const game = mustPass("The game", checkGame(document));
const math = mustPass("The math facts", checkMathFacts(facts));

it("has a game that runs with the studio's libraries, scene and math", () => {
  const { errors } = gameCheck({
    game,
    side: "frontend",
    world: {
      libraries: registry,
      systems: [clock, assets, stage, audio, input, network].map(
        ({ descriptor }) => descriptor,
      ),
      engineFields,
    },
    math,
    scenes: readScenes(scenes, motions).read(),
  });
  expect(errors).toEqual([]);
  expect(game.math.identity).toBe(identity.mathHash);
  expect(math.identity).toBe(identity.mathHash);
});

it("pins the scene at the revision that it has", () => {
  const { "pocket-table": table } = readScenes(scenes).read();
  expect(game.scenes["pocket-table"]?.revision).toBe(table?.revision);
});

it("has a balance after each round that follows from the one before", () => {
  const paid = { win: 300, loss: 0 };
  expect(
    rounds.map(({ id, session, answer }) => [
      id,
      Number(answer.balance) - Number(session.balance) + Number(answer.bet),
    ]),
  ).toEqual(Object.entries(paid));
});
