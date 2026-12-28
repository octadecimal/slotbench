import type { Data, ModuleContext } from "mechanaria-engine-core/contract";
import { openGame } from "../../src/open-game.ts";
import { registry } from "../../src/registry.ts";
import pocketLines from "mechanaria-pocket-lines/game.json" with { type: "json" };

declare global {
  interface Window {
    turnGame: Awaited<ReturnType<typeof openGame>>;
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
    const running = create(context);
    const call = running.call.bind(running);
    running.call = (trigger, data = {}) => {
      window.roundCalls.push({ module: descriptor.name, trigger, data });
      return call(trigger, data);
    };
    return running;
  };
}
window.turnGame = await openGame(document, pocketLines);
