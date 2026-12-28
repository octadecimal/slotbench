import { mustPass } from "mechanaria-engine-core/contract";
import { checkGame } from "mechanaria-engine-core/document";
import { engineFields } from "mechanaria-engine-core/engine";
import { buildGraph } from "mechanaria-engine-core/graph";
import { createEngine } from "mechanaria-engine-core/walk";
import { createNetwork } from "mechanaria-engine-frontend/systems/network";
import { checkFrontend } from "./check-frontend.ts";
import { registry } from "./registry.ts";
import { scenes, showFailure, startSystems } from "./start-systems.ts";
import { showStatus } from "./status-line.ts";

const report = (failure: unknown) => console.error(failure);

/** Checks a game document, or says everything that keeps it from running. */
function readGame(document: unknown) {
  const game = mustPass("The game", checkGame(document));
  const { errors } = checkFrontend(game);
  if (errors.length === 0) return game;
  const lines = errors.map(({ at, message }) => `${at}: ${message}`);
  throw new Error(lines.join("\n"));
}

/**
 * Runs a game on a page, with the server of that page. The page then needs nothing more:
 * the server says what happens, the engine shows it, and presses come from the player.
 */
export async function openGame(page: Document, document: unknown) {
  const line = page.querySelector<HTMLElement>('[role="status"]');
  if (!line) throw new Error("The page has no status line.");
  let game;
  try {
    game = readGame(document);
  } catch (error) {
    showFailure(page, error);
    throw error;
  }
  const systems = await startSystems(page, {
    bank: game.sounds,
    onStage: game.stage,
    plays: game.scenes,
  });
  const { stage, assets, audio, clock, input } = systems;
  const network = createNetwork({
    clock: clock.system,
    storage: () => sessionStorage,
    report,
  });
  const graph = mustPass(
    "The frontend of the game",
    buildGraph({
      game,
      side: "frontend",
      libraries: registry,
      systems: [stage, assets, audio, clock, input, network],
      engineFields,
      scenes,
      report,
    }),
  );
  const engine = createEngine({ graph, clock: clock.system, report });
  input.running.listen((event) => {
    if (event === "skipPressed") engine.skip();
  });
  const model = graph.model.reader;
  showStatus({
    line,
    network: network.running,
    model,
    word(key) {
      // Before the first session, only the page knows a language.
      const spoken = model.read("session.language") as string;
      return game.text[spoken || page.documentElement.lang]?.[key] ?? key;
    },
  });
  network.start(engine);
  return {
    model,
    corners: (ref: Parameters<typeof stage.corners>[0]) => stage.corners(ref),
    /** Closes the game. Another one needs a new canvas. */
    stop() {
      engine.stop();
      network.stop();
      input.stop();
      audio.stop();
      stage.stop();
      clock.stop();
      line.textContent = "";
    },
  };
}
