import { loadPageGame } from "./game-files.ts";
import { openGame } from "./open-game.ts";

export const game = await openGame(document, loadPageGame(document));
