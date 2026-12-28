import { createStandInNetwork } from "mechanaria-engine-core/systems/frontend/network";
import { loadPageGame, loadRecordedRounds } from "./game-files.ts";
import { scenesOf } from "./game-parts.ts";
import { registry } from "./registry.ts";
import { showFailure, startSystems } from "./start-systems.ts";
import { bankOf } from "./workbench/sounds.ts";
import { showWorkbench } from "./workbench/show-workbench.ts";

const files = await loadPageGame(document).catch((error: unknown) => {
  showFailure(document, error);
  throw error;
});
const rounds = loadRecordedRounds(document);
document.title = files.game.title;
document.querySelector("canvas")?.setAttribute("aria-label", files.game.title);

// There is no backend here, so this only says what was asked for.
const network = createStandInNetwork((bet) =>
  note("network", "was asked for a round", { bet }),
);
const note = showWorkbench({
  page: document,
  systems: [
    ...Object.values(
      await startSystems(document, files, {
        bank: { ...bankOf(registry), ...files.game.sounds },
      }),
    ),
    network,
  ],
  registry,
  scenes: scenesOf(files),
  rounds,
});
