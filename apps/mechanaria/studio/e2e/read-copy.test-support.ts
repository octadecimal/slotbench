// Loaded with `node --import` before the game's server, so that the server reads a copy of
// the game in place of the game's own file. It says so, for the test to see.
import { registerHooks } from "node:module";
import process from "node:process";
import { pathToFileURL } from "node:url";

const copy = process.env["MECHANARIA_GAME_COPY"];
if (!copy) throw new Error("Name the copy of the game.");

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier !== "mechanaria-pocket-lines/game.json") {
      return nextResolve(specifier, context);
    }
    console.log(`Reading the copy ${copy}`);
    return {
      url: pathToFileURL(copy).href,
      format: "json",
      shortCircuit: true,
    };
  },
});
