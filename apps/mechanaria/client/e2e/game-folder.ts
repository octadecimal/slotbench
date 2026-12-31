import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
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

/**
 * Gives a test's own copy of a game short reel stops so tests that check win
 * presentation, chrome, or recovery do not wait for a full weighted spin.
 */
export async function shortStops(folder: string) {
  const path = join(folder, "game.json");
  const doc = JSON.parse(await readFile(path, "utf8")) as {
    frontend?: {
      children?: {
        reelSet?: { settings?: Record<string, unknown> };
      };
    };
  };
  const reelSet = doc.frontend?.children?.reelSet;
  if (!reelSet) return;
  reelSet.settings = {
    ...reelSet.settings,
    stagger: 80,
    pullDistance: 0,
    pullMs: 0,
    startStagger: 0,
    minSpinMs: 0,
    springMs: 0,
    blurSpeed: 0,
    tensionCount: 0,
  };
  await writeFile(path, JSON.stringify(doc, null, 2));
}

/** The page has its session. */
export function session(page: Page) {
  return page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/session" && response.ok(),
  );
}
