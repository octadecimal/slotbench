// @vitest-environment node
import { readdir, readFile } from "node:fs/promises";
import { mustPass } from "mechanaria-engine-core/contract";
import { checkGame, type Game } from "mechanaria-engine-core/document";
import { engineFields } from "mechanaria-engine-core/engine";
import { checkMathFacts } from "mechanaria-engine-core/math";
import { checkRecordedRound } from "mechanaria-engine-core/wire";
import { createDocument } from "mechanaria-studio-editing/create-document";
import type { SampleRound } from "mechanaria-studio-editing/rounds";
import { expect, it } from "vitest";
import { z } from "zod";
import { registry } from "./registry.ts";

const fallingSix = new URL(
  "../../../../libs/mechanaria/games/falling-six/",
  import.meta.url,
);
const json = async (file: string): Promise<unknown> =>
  JSON.parse(await readFile(new URL(file, fallingSix), "utf8"));

const refusal = /wins\.quiet "amount" is only for games without falls/;

/** The studio's document of Falling Six, without its scene. */
async function open(change: (game: Game) => void = () => {}) {
  const game = mustPass("The game", checkGame(await json("game.json")));
  change(game);
  const written = z.json().parse(game);
  const files = await readdir(new URL("math/rounds/", fallingSix));
  const rounds = await Promise.all(
    files.map(async (file): Promise<SampleRound> => {
      const round = mustPass(
        file,
        checkRecordedRound(await json(`math/rounds/${file}`)),
      );
      return {
        id: file,
        title: file,
        session: {
          balance: "0",
          currency: "USD",
          language: "en",
          rules: {
            betLevels: ["100"],
            minimumSpinMs: 0,
            autoplay: false,
            quickStop: false,
            turbo: false,
          },
        },
        answer: {
          outcome: "settled",
          requestId: file,
          bet: "100",
          balance: "0",
          round,
        },
      };
    }),
  );
  return createDocument({
    storage: {
      open: () => Promise.resolve({ document: written, version: "1" }),
      save: () => Promise.resolve({ saved: true, version: "2" }),
    },
    scenes: { read: () => ({}), subscribe: () => () => {} },
    math: mustPass(
      "The math facts",
      checkMathFacts(await json("math/facts.json")),
    ),
    world: { libraries: registry, systems: [], engineFields },
    rounds,
    file: { document: written, version: "1" },
    game,
  });
}

const setting = {
  link: "frontend/children/winPresentation",
  name: "highlight.quiet",
};
const messages = (problems: readonly { readonly message: string }[]) =>
  problems.map(({ message }) => message).join("\n");

it("refuses amount for a game whose symbols fall", async () => {
  const document = await open();
  expect(messages(document.read().reading.errors)).not.toMatch(refusal);

  const refused = document.run({
    command: "set-setting",
    at: setting,
    value: "amount",
  });
  expect(messages(refused)).toMatch(refusal);
});

it("names amount that a file was given by hand", async () => {
  const document = await open((game) => {
    const link = game.frontend.children["winPresentation"];
    if (!link || "group" in link) throw new Error("There is no such link.");
    link.settings["highlight.quiet"] = "amount";
  });

  expect(document.read().reading.errors).toContainEqual(
    expect.objectContaining({
      at: "frontend/children/winPresentation/settings/highlight.quiet",
      message: expect.stringMatching(refusal) as string,
    }),
  );
});
