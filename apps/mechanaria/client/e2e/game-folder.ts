import { cp, mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";

const games = new URL("../../../../libs/mechanaria/games/", import.meta.url);

/** A copy of one of the repository's games, for a test to change. */
export async function copyGame(temp: string, source = "pocket-lines") {
  const folder = join(temp, source);
  await mkdir(folder);
  await Promise.all(
    ["game.json", "assets", "scene", "math"].map((name) =>
      cp(new URL(`${source}/${name}`, games), join(folder, name), {
        recursive: true,
      }),
    ),
  );
  return folder;
}

/** The page has its session. */
export function session(page: Page) {
  return page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/session" && response.ok(),
  );
}
