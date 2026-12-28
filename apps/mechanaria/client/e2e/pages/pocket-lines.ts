import { loadPageGame } from "../../src/game-files.ts";

export function pocketLines(page: Document) {
  return loadPageGame(page, new URL("/e2e/pocket-lines/", page.baseURI));
}
