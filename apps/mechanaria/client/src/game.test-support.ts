import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { mustPass } from "mechanaria-engine-core/contract";
import { checkGame } from "mechanaria-engine-core/document";
import { checkMathFacts } from "mechanaria-engine-core/math";
import { attachSceneMotion, readScene } from "mechanaria-engine-frontend/scene";
import type { Post } from "mechanaria-engine-frontend/systems/network";
import document from "mechanaria-pocket-lines/game.json" with { type: "json" };
import sceneDocument from "mechanaria-pocket-lines/scene/scene.json" with { type: "json" };
import factsDocument from "mechanaria-pocket-lines/math/facts.json" with { type: "json" };
import { scenesOf } from "./game-parts.ts";
import { openHeadlessGame, settleMicrotasks } from "./headless-game.ts";

export const game = mustPass("The game", checkGame(document));
export const scene = await attachSceneMotion(
  readScene(sceneDocument),
  (motionFile) => {
    const json: unknown = JSON.parse(
      readFileSync(
        fileURLToPath(
          import.meta.resolve(`mechanaria-pocket-lines/${motionFile}`),
        ),
        "utf8",
      ),
    );
    return Promise.resolve({ raw: json });
  },
);
export const facts = mustPass("The math facts", checkMathFacts(factsDocument));
const scenes = scenesOf({ scene });

/** One that has had no round. */
export const session = {
  sessionId: "a".repeat(32),
  balance: "100000",
  currency: "EUR",
  language: "en",
  rules: {
    betLevels: ["100", "200", "500", "1000"],
    minimumSpinMs: 0,
    autoplay: false,
    quickStop: false,
    turbo: false,
  },
};

/** Lets everything that waits for no clock happen. */
export const settle = () => settleMicrotasks();

/**
 * The finished game with every real module and the real network, on systems that a test
 * controls. The scene is measured as on the page. `kept` is the storage of the tab.
 */
export function openHeadless(post: Post, kept = new Map<string, string>()) {
  const opened = openHeadlessGame({ game, scenes, post, kept });
  return {
    ...opened,
    /** What a readout says. */
    readout: (name: "balance" | "bet" | "win") =>
      opened.stage
        .attached(
          opened.stage.system.element({
            scene: "pocket-table",
            element: `${name}-value`,
          }),
        )
        .map((one) => ("text" in one ? one.text : ""))
        .join(""),
  };
}
