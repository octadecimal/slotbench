import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mustPass } from "mechanaria-engine-core/contract";
import { checkGame } from "mechanaria-engine-core/document";
import { readGameFolder } from "mechanaria-game-folder";
import { describe, expect, it } from "vitest";
import { checkCelebration } from "../src/check-celebration.ts";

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

  it("checks a newly added game folder without naming it anywhere", async () => {
    const temp = await mkdtemp(join(tmpdir(), "celebration-extra-"));
    try {
      const target = join(temp, "extra-game");
      await Promise.all(
        ["game.json", "scene", "assets", "math"].map((part) =>
          cp(join(gamesRoot, "pocket-lines", part), join(target, part), {
            recursive: true,
          }),
        ),
      );
      const folder = await readGameFolder(target);
      expect(await checkCelebration(folder)).toEqual([]);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });

  it("is not blind: fails on broken stars, broken special-win sign, and an empty game", async () => {
    const pocket = await readGameFolder(join(gamesRoot, "pocket-lines"));
    const sample = await readGameFolder(join(gamesRoot, "sample-six"));

    // 1. Broken stars in Pocket Lines (winSparkle does not ask settled.celebrates)
    const brokenStarsGame = structuredClone(pocket.game);
    const sparkleDo = brokenStarsGame.frontend.orchestrations["winSparkle"] as {
      do: unknown[];
    };
    const sparkleIf = sparkleDo.do[0] as { then: unknown[] };
    sparkleDo.do = sparkleIf.then;
    const starProblems = await checkCelebration({
      ...pocket,
      game: mustPass("Broken stars", checkGame(brokenStarsGame)),
    });
    expect(starProblems.some((p) => p.includes("win-sparkle"))).toBe(true);

    // 2. Broken special-win sign in Sample Six (announceFeature does not ask settled.celebrates)
    const brokenFeatureGame = structuredClone(sample.game);
    const featureDo = brokenFeatureGame.frontend.orchestrations[
      "announceFeature"
    ] as { do: unknown[] };
    const featureIf = featureDo.do[0] as { then: unknown[] };
    featureDo.do = featureIf.then;
    const featureProblems = await checkCelebration({
      ...sample,
      game: mustPass("Broken feature", checkGame(brokenFeatureGame)),
    });
    expect(featureProblems.some((p) => p.includes("special-win"))).toBe(true);

    // 3. Empty game that starts nothing at all
    const emptyGame = structuredClone(pocket.game);
    delete emptyGame.frontend.children["winPresentation"];
    emptyGame.frontend.orchestrations = {
      takeLastBet: emptyGame.frontend.orchestrations["takeLastBet"]!,
      drawn: emptyGame.frontend.orchestrations["drawn"]!,
      roundCompleted: emptyGame.frontend.orchestrations["roundCompleted"]!,
    };
    const emptyProblems = await checkCelebration({
      ...pocket,
      game: mustPass("Empty game", checkGame(emptyGame)),
    });
    expect(emptyProblems.some((p) => p.includes("No plain win box"))).toBe(
      true,
    );
    expect(emptyProblems.some((p) => p.includes("was never shown"))).toBe(true);
  });
});
