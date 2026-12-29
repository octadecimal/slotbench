import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { readGameFolder } from "mechanaria-game-folder";
import { describe, expect, it } from "vitest";
import { checkCelebration } from "./check-celebration.ts";

const gamesRoot = join(
  import.meta.dirname,
  "../../../../libs/mechanaria/games",
);

describe("celebration check across all games", async () => {
  const entries = await readdir(gamesRoot, { withFileTypes: true });
  const gameFolders = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  it.each(gameFolders)("%s celebrates only what is won", async (name) => {
    const folder = await readGameFolder(join(gamesRoot, name));
    const problems = await checkCelebration(folder);
    expect(problems).toEqual([]);
  });
});
