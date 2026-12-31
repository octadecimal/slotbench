import { mustPass } from "mechanaria-engine-core/contract";
import { createStandInNetwork } from "mechanaria-engine-core/systems/frontend/network";
import {
  checkRecordedRound,
  type RecordedRound,
} from "mechanaria-engine-core/wire";
import { loadPageGame } from "./game-files.ts";
import { scenesOf } from "./game-parts.ts";
import { registry } from "./registry.ts";
import { showFailure, startSystems } from "./start-systems.ts";
import { bankOf } from "./workbench/sounds.ts";
import { showWorkbench } from "./workbench/show-workbench.ts";

/** The workbench's rehearsals are included only on its own page. */
function loadRecordedRounds(page: Document): Record<string, RecordedRound> {
  const json: unknown = JSON.parse(
    page.querySelector("#recorded-rounds")?.textContent ?? "{}",
  );
  if (typeof json !== "object" || json === null || Array.isArray(json)) {
    throw new Error("The recorded rounds must be listed by name.");
  }
  return Object.fromEntries(
    Object.entries(json).map(([name, round]: [string, unknown]) => [
      name,
      mustPass(`math/rounds/${name}.json`, checkRecordedRound(round)),
    ]),
  );
}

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
