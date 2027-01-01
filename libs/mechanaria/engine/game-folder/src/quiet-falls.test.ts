import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { defineGroup, mustPass } from "mechanaria-engine-core/contract";
import { checkGame } from "mechanaria-engine-core/document";
import { quietFallProblems } from "mechanaria-engine-core/game-check";
import { winHighlight } from "mechanaria-win-highlight-frontend";
import { beforeAll, expect, it, vi } from "vitest";
import { readGameFolder } from "./index.ts";

vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

const fallingSix = new URL("../../../games/falling-six/", import.meta.url);
let rounds: Awaited<ReturnType<typeof readGameFolder>>["math"]["rounds"];

beforeAll(async () => {
  rounds = (await readGameFolder(fileURLToPath(fallingSix))).math.rounds;
});

const highlight = {
  library: "mechanaria-win-highlight-frontend",
  version: "0.1.0",
};

/** A group around the highlight, as a library could have it. */
function wrapper(exposed: object, inside: object = {}) {
  return defineGroup({
    name: "test-wrapper",
    version: "0.1.0",
    title: "Wrapper",
    about: "A highlight inside a group.",
    children: { highlight: { ...highlight, ...inside } },
    exposes: { settings: exposed },
  });
}

/** What is said of Falling Six with one child, and these libraries. */
async function problems(
  child: object,
  libraries: Parameters<typeof quietFallProblems>[1]["libraries"],
) {
  const json = JSON.parse(
    await readFile(new URL("game.json", fallingSix), "utf8"),
  ) as { frontend: object };
  const game = mustPass(
    "The game",
    checkGame({
      ...json,
      frontend: { ...json.frontend, children: { wrap: child } },
    }),
  );
  const world = { libraries, systems: [], engineFields: {} };
  return quietFallProblems(game, world, rounds).map(({ at }) => at);
}

it("leaves another module that has a setting of the same name", async () => {
  const other = {
    ...winHighlight,
    descriptor: {
      ...winHighlight.descriptor,
      name: "mechanaria-other-frontend",
    },
  };
  await expect(
    problems(
      {
        library: "mechanaria-other-frontend",
        version: "0.1.0",
        settings: { quiet: "amount" },
      },
      [other],
    ),
  ).resolves.toEqual([]);
});

it("finds amount under the name that a group gives the setting", async () => {
  await expect(
    problems(
      {
        library: "test-wrapper",
        version: "0.1.0",
        settings: { smallReturn: "amount" },
      },
      [
        winHighlight,
        wrapper({ smallReturn: { child: "highlight", setting: "quiet" } }),
      ],
    ),
  ).resolves.toEqual(["frontend/children/wrap/settings/smallReturn"]);
});

it("finds amount that a group sets inside itself, and names the link", async () => {
  await expect(
    problems({ library: "test-wrapper", version: "0.1.0" }, [
      winHighlight,
      wrapper({}, { settings: { quiet: "amount" } }),
    ]),
  ).resolves.toEqual(["frontend/children/wrap"]);
});
