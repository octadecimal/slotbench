import type { Data, ModuleContext } from "mechanaria-engine-core/contract";
import { stage } from "mechanaria-engine-core/systems/frontend/stage";
import { openGame } from "../../src/open-game.ts";
import { registry } from "../../src/registry.ts";
import { loadPageGame } from "../../src/game-files.ts";

declare global {
  interface Window {
    /** How far the opening of the reels is from the spin button. Each layout has its own. */
    fromButton: () => number;
    turnGame: NonNullable<Awaited<ReturnType<typeof openGame>>>;
    roundCalls: {
      readonly module: string;
      readonly trigger: string;
      readonly data: Data;
    }[];
  }
}

window.roundCalls = [];
for (const library of registry) {
  if (!("descriptor" in library)) continue;
  const { descriptor } = library;
  const create = library.create.bind(library);
  library.create = (context: ModuleContext) => {
    if (descriptor.name === "mechanaria-win-highlight-frontend") {
      const button = context
        .system(stage)
        .element({ scene: "pocket-table", element: "spin-button" });
      window.fromButton = () => button.grid.opening.x;
    }
    const running = create(context);
    const call = running.call.bind(running);
    running.call = (trigger, data = {}) => {
      window.roundCalls.push({ module: descriptor.name, trigger, data });
      return call(trigger, data);
    };
    return running;
  };
}
const opened = await openGame(document, loadPageGame(document));
if (!opened) throw new Error("The game failed to open.");
window.turnGame = opened;
